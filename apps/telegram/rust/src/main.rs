mod bot;
mod env;
mod http;
mod screens;
mod webhook;

use axum::{
    Router,
    http::StatusCode,
    routing::{get, post},
};
use bot::{Bot, Limits, ResultKind};
use invictus_telegram::with_liveness;
use std::{process::ExitCode, sync::Arc};
use tokio::{
    net::TcpListener,
    sync::{Mutex, Semaphore, watch},
};
use url::Url;

struct Service {
    config: env::Config,
    api: http::Client,
    bot: Option<Bot>,
    limits: Mutex<Limits>,
    cards: Mutex<webhook::Cards>,
    groups: Mutex<std::collections::VecDeque<String>>,
    capacity: Semaphore,
}

async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let Ok(mut term) = signal(SignalKind::terminate()) else {
            eprintln!("Signal listener failed");
            return;
        };
        tokio::select! {_=term.recv()=>{},_=tokio::signal::ctrl_c()=>{}}
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

async fn serve(
    service: Arc<Service>,
    stop: impl Future<Output = ()> + Send + 'static,
) -> Result<(), String> {
    let listener = TcpListener::bind((service.config.host.as_str(), service.config.port))
        .await
        .map_err(|_| "Telegram listener unavailable")?;
    let (tx, rx) = watch::channel(false);
    let ready = rx.clone();
    let app = with_liveness(Router::new())
        .route(
            "/readyz",
            get(move || async move {
                if *ready.borrow() {
                    StatusCode::SERVICE_UNAVAILABLE
                } else {
                    StatusCode::OK
                }
            }),
        )
        .route("/telegram/webhook", post(webhook::handle))
        .with_state(service.clone());
    let delivery = tokio::spawn(bot::run(service, rx));
    let drain = tx.clone();
    let result = axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            stop.await;
            drain.send_replace(true);
        })
        .await;
    tx.send_replace(true);
    delivery
        .await
        .map_err(|_| "Delivery stopped unexpectedly")?;
    result.map_err(|_| "Telegram server stopped".into())
}

async fn start(
    origin: Url,
    args: Vec<String>,
    stop: impl Future<Output = ()> + Send + 'static,
) -> Result<(), String> {
    let mut config = env::load()?;

    let dry = args == ["setup", "--dry-run"];
    if !args.is_empty() && !dry && args != ["setup"] {
        return Err("Usage: invictus-telegram [setup [--dry-run]]".into());
    }

    let bot = if let Some(token) = config.bot.take() {
        Some(Bot {
            client: http::Client::new(origin, None, config.timeout)?,
            token,
        })
    } else {
        None
    };
    if !args.is_empty() {
        if !env::public(&config.web) {
            return Err("Setup needs a public HTTPS origin".into());
        }
        for (method, mut body) in screens::setup(&config.web) {
            if dry {
                println!("{method} {body}");
                continue;
            }
            let bot = bot.as_ref().ok_or("Setup needs TELEGRAM_BOT_TOKEN")?;
            if method == "setWebhook" {
                body["secret_token"] = serde_json::Value::String(
                    std::env::var("TELEGRAM_WEBHOOK_SECRET")
                        .map_err(|_| "Missing webhook secret")?,
                )
            }
            if !matches!(bot.call(method, body).await, ResultKind::Sent) {
                return Err(format!("Setup failed at {method}"));
            }
        }
        return Ok(());
    }
    let api = http::Client::new(
        config.api.clone(),
        Some(config.bearer.clone()),
        config.timeout,
    )?;
    let service = Arc::new(Service {
        api,
        config,
        bot,
        limits: Mutex::default(),
        cards: Mutex::default(),
        groups: Mutex::default(),
        capacity: Semaphore::new(64),
    });
    serve(service, stop).await
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let Ok(origin) = Url::parse("https://api.telegram.org") else {
        return ExitCode::FAILURE;
    };
    match start(origin, std::env::args().skip(1).collect(), shutdown()).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
#[path = "../tests/fakes/process.rs"]
mod process;
