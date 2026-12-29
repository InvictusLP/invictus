use crate::{Service, bot::ResultKind, screens};
use axum::{
    Json,
    extract::{Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use invictus_telegram::{
    admission::{Action, AdmittedUpdate},
    dispatch::{Dispatch, LinkRequest, StatusRequest, plan},
    outcome::{LinkReport, MAX_STATUS_BYTES, StatusReport, link_report, status_report},
};
use serde_json::{Value, json};
use std::{collections::VecDeque, sync::Arc, time::Duration};
use tokio::time::{sleep, timeout};

pub type Cards = VecDeque<(String, i64)>;

impl Service {
    async fn status(&self, user: StatusRequest) -> StatusReport {
        self.api
            .call(&user.path_and_query(), None, None, MAX_STATUS_BYTES)
            .await
            .map_or(StatusReport::Unavailable, |(code, body)| {
                status_report(code, &body)
            })
    }

    async fn reply(&self, update: AdmittedUpdate, sender: String) -> Value {
        let web = &self.config.web;
        match plan(update) {
            Dispatch::Start(user) | Dispatch::Status(user) => {
                screens::home(web, self.status(user).await, false)
            }
            Dispatch::Help => screens::help(),
            Dispatch::Redeem(request) => {
                let report = self
                    .api
                    .call(
                        LinkRequest::PATH,
                        Some(request.body()),
                        Some(request.idempotency_key()),
                        0,
                    )
                    .await
                    .map_or(LinkReport::Unavailable, |(code, _)| link_report(code));
                if report == LinkReport::ReportedLinked {
                    screens::home(web, self.status(StatusRequest(sender)).await, true)
                } else {
                    screens::link_error(web, report)
                }
            }
            Dispatch::Unavailable => screens::link_error(web, LinkReport::Invalid),
            _ => screens::unknown(web),
        }
    }

    async fn typing(&self, chat: &str, f: impl Future<Output = Value>) -> Value {
        let Some(bot) = &self.bot else { return f.await };
        tokio::pin!(f);
        tokio::select! {
            reply=&mut f=>reply,
            _=sleep(Duration::from_millis(350))=>{
                tokio::select!{
                    reply=&mut f=>reply,
                    _=bot.call("sendChatAction",json!({"chat_id":chat,"action":"typing"}))=>f.await
                }
            }
        }
    }

    async fn card(&self, chat: &str, tapped: Option<i64>, mut body: Value) -> Response {
        body["chat_id"] = json!(chat);
        let Some(bot) = &self.bot else {
            body["method"] = json!("sendMessage");
            return Json(body).into_response();
        };
        if !self.slot(chat).await {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
        let known = self
            .cards
            .lock()
            .await
            .iter()
            .find(|(id, _)| id == chat)
            .map(|(_, id)| *id);
        if let Some(id) = known.or(tapped) {
            body["message_id"] = json!(id);
            let answer = bot.request("editMessageText", body.clone()).await;
            if let Some((StatusCode::BAD_REQUEST, bytes)) = &answer {
                let error = serde_json::from_slice::<Value>(bytes).unwrap_or_default();
                if error["description"]
                    .as_str()
                    .is_some_and(|s| s.contains("message is not modified"))
                    || tapped.is_some()
                {
                    return StatusCode::OK.into_response();
                }
                if !error["description"].as_str().is_some_and(|s| {
                    s.contains("message to edit not found") || s.contains("message can't be edited")
                }) {
                    return StatusCode::SERVICE_UNAVAILABLE.into_response();
                }
                body.as_object_mut()
                    .map(|fields| fields.remove("message_id"));
                if !self.slot(chat).await {
                    return StatusCode::SERVICE_UNAVAILABLE.into_response();
                }
            } else {
                return self.card_result(chat, answer).await;
            }
        }
        self.card_result(chat, bot.request("sendMessage", body).await)
            .await
    }

    async fn card_result(&self, chat: &str, answer: crate::http::Answer) -> Response {
        if let Some((StatusCode::OK, bytes)) = &answer
            && let Ok(value) = serde_json::from_slice::<Value>(bytes)
            && value["ok"] == true
            && let Some(id) = value["result"]["message_id"].as_i64().filter(|id| *id > 0)
        {
            let mut cards = self.cards.lock().await;
            cards.retain(|(key, _)| key != chat);
            cards.push_back((chat.to_owned(), id));
            if cards.len() > 1000 {
                cards.pop_front();
            }
            return StatusCode::OK.into_response();
        }
        match crate::bot::classify(answer) {
            ResultKind::Dropped | ResultKind::Sent => StatusCode::OK,
            ResultKind::Limited(wait) => {
                self.pause(wait).await;
                StatusCode::SERVICE_UNAVAILABLE
            }
            _ => StatusCode::SERVICE_UNAVAILABLE,
        }
        .into_response()
    }
}

pub async fn handle(State(s): State<Arc<Service>>, request: Request) -> Response {
    let Ok(_permit) = s.capacity.try_acquire() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let update = match timeout(s.config.timeout, s.config.admission.admit(request)).await {
        Ok(Ok(v)) => v,
        Ok(Err(code)) => return code.into_response(),
        Err(_) => return StatusCode::REQUEST_TIMEOUT.into_response(),
    };
    if let Some(query) = update.callback {
        let mut answer = json!({"callback_query_id":query.id});
        let Some(bot) = &s.bot else {
            answer["method"] = json!("answerCallbackQuery");
            return Json(answer).into_response();
        };
        if !matches!(
            bot.call("answerCallbackQuery", answer).await,
            ResultKind::Sent
        ) {
            return StatusCode::OK.into_response();
        }
        let Some((chat, id, action)) = query.target else {
            return StatusCode::OK.into_response();
        };
        let body = match action {
            Action::Help => screens::help(),
            Action::Home => {
                s.typing(&chat, async {
                    screens::home(
                        &s.config.web,
                        s.status(StatusRequest(chat.clone())).await,
                        false,
                    )
                })
                .await
            }
        };
        return s.card(&chat, Some(id), body).await;
    }
    if let Some(group) = update.group {
        let mut groups = s.groups.lock().await;
        if groups.contains(&group) {
            return StatusCode::OK.into_response();
        }
        groups.push_back(group.clone());
        if groups.len() > 1000 {
            groups.pop_front();
        }
        drop(groups);
        let mut body = screens::private_only(&s.config.web);
        body["chat_id"] = json!(group);
        body["method"] = json!("sendMessage");
        return Json(body).into_response();
    }
    let Some(message) = update.message() else {
        return StatusCode::OK.into_response();
    };
    let (chat, sender) = (message.chat_id(), message.telegram_user());
    let body = s.typing(&chat, s.reply(update, sender)).await;
    s.card(&chat, None, body).await
}
