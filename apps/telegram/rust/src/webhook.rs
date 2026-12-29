use crate::{Service, bot::ResultKind, screens};
use axum::{
    Json,
    extract::{Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use invictus_telegram::{
    admission::{Action, AdmittedUpdate, Change},
    command::Page,
    dispatch::{Dispatch, LinkRequest, StatusRequest, plan},
    outcome::{LinkReport, MAX_STATUS_BYTES, StatusReport, link_report, status_report},
};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::time::{sleep, timeout};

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
            Dispatch::Page(page) => {
                self.navigate(&sender, Action::Page(page, String::new()), None)
                    .await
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

    async fn navigate(&self, user: &str, action: Action, update: Option<i64>) -> Value {
        let web = &self.config.web;
        let mut payload = None;
        let mut key = None;
        let mut cursor = String::new();
        let (mut path, view) = match &action {
            Action::Home => {
                return screens::home(
                    web,
                    self.status(StatusRequest(user.to_owned())).await,
                    false,
                );
            }
            Action::Help => return screens::help(),
            Action::ConfirmUnlink => return screens::confirm(),
            Action::Page(page, at) => {
                cursor = at.clone();
                let mut path = match page {
                    Page::Positions => "positions?limit=1",
                    Page::Alerts => "inbox?limit=5",
                    Page::Settings | Page::Rules => "rules?limit=5",
                    Page::Wallet => "wallets",
                    Page::Sessions => "sessions?limit=5",
                    Page::Result => "result?period=7d",
                    Page::Web => return screens::web(web),
                }
                .to_owned();
                if !cursor.is_empty() && *page != Page::Wallet {
                    path.push(if path.contains('?') { '&' } else { '?' });
                    path.push_str("cursor=");
                    path.push_str(&cursor)
                }
                (path, Some(*page))
            }
            Action::Rule(id) => (format!("rules/{id}"), None),
            action => {
                let Some(id) = update else {
                    return screens::retry();
                };
                key = Some(format!("telegram-update-{id}"));
                match action {
                    Action::Unlink => ("unlink".to_owned(), None),
                    Action::Read(id) => {
                        payload = Some(if id.is_empty() {
                            json!({"all":true})
                        } else {
                            json!({"ids":[id]})
                        });
                        ("inbox".to_owned(), None)
                    }
                    Action::Change {
                        rule,
                        revision,
                        choice,
                    } => {
                        let mut body = json!({"revision":revision});
                        match choice {
                            Change::On | Change::Off => {
                                body["enabled"] = json!(matches!(choice, Change::On))
                            }
                            Change::Unmute => body["mutedUntil"] = Value::Null,
                            Change::Mute(seconds) => {
                                body["mutedUntil"] = json!(
                                    time::OffsetDateTime::now_utc()
                                        .unix_timestamp()
                                        .unsigned_abs()
                                        + seconds
                                )
                            }
                        }
                        payload = Some(body);
                        (format!("rules/{rule}"), None)
                    }
                    _ => return screens::retry(),
                }
            }
        };
        path.insert_str(0, "/v1/telegram/");
        let Some((code, bytes)) = self
            .api
            .request(&path, payload, key.as_deref(), 1_500_000, Some(user))
            .await
        else {
            return screens::retry();
        };
        if code == StatusCode::NOT_FOUND {
            return screens::home(
                web,
                self.status(StatusRequest(user.to_owned())).await,
                false,
            );
        }
        if code == StatusCode::CONFLICT {
            return screens::changed();
        }
        if !code.is_success() {
            return screens::retry();
        }
        if matches!(action, Action::Unlink) && code == StatusCode::NO_CONTENT {
            return screens::disconnected(web);
        }
        let Ok(data) = serde_json::from_slice::<Value>(&bytes) else {
            return screens::retry();
        };
        match view {
            Some(page) => screens::page(web, page, &cursor, &data),
            None if matches!(action, Action::Read(_)) => screens::read(&data),
            None => screens::rule(&data),
        }
        .unwrap_or_else(screens::retry)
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

    /// A tap changes the message it was made on; a typed command gets a new message, where the user is looking.
    async fn card(
        &self,
        chat: &str,
        user: &str,
        update: i64,
        tapped: Option<i64>,
        mut body: Value,
    ) -> Response {
        body["chat_id"] = json!(chat);
        let Some(bot) = &self.bot else {
            body["method"] = json!("sendMessage");
            return Json(body).into_response();
        };
        if !self.slot(chat).await {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
        if let Some(id) = tapped {
            let mut edit = body.clone();
            if let Some(fields) = edit.as_object_mut() {
                fields.remove("protect_content");
            }
            edit["message_id"] = json!(id);
            let answer = bot.request("editMessageText", edit).await;
            let gone =
                matches!(&answer, Some((StatusCode::BAD_REQUEST, bytes)) if !unchanged(bytes));
            if !gone {
                return self.card_result(user, update, answer).await;
            }
            if !self.slot(chat).await {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
        }
        self.card_result(user, update, bot.request("sendMessage", body).await)
            .await
    }

    async fn card_result(&self, user: &str, update: i64, answer: crate::http::Answer) -> Response {
        match crate::bot::classify(answer) {
            // Asking Telegram to resend an update it can never answer would hold up the updates behind it.
            ResultKind::Dropped => {
                self.unreachable(user, &format!("update-{update}")).await;
                StatusCode::OK
            }
            ResultKind::Sent | ResultKind::Rejected => StatusCode::OK,
            ResultKind::Limited(wait) => {
                self.pause(wait).await;
                StatusCode::SERVICE_UNAVAILABLE
            }
            ResultKind::Retry(_) => StatusCode::SERVICE_UNAVAILABLE,
        }
        .into_response()
    }
}

/// The card already shows what the tap asked for.
fn unchanged(answer: &[u8]) -> bool {
    serde_json::from_slice::<Value>(answer).is_ok_and(|v| {
        v["description"]
            .as_str()
            .is_some_and(|s| s.contains("message is not modified"))
    })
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
        let Some((chat, id, action, update_id)) = query.target else {
            return StatusCode::OK.into_response();
        };
        let body = s
            .typing(&chat, s.navigate(&chat, action, Some(update_id)))
            .await;
        return s.card(&chat, &chat, update_id, Some(id), body).await;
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
    if chat != sender
        && matches!(
            invictus_telegram::command::command_of(message.text()),
            Some(invictus_telegram::command::Command::Page(_))
        )
    {
        return StatusCode::OK.into_response();
    }
    let id = message.update_id();
    let body = s.typing(&chat, s.reply(update, sender.clone())).await;
    s.card(&chat, &sender, id, None, body).await
}
