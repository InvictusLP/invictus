//! SQL and guarded provider service. The dispatcher never receives business-table credentials.
use crate::dispatch::{pg_name, regular, setting};
use crate::intake::{DrainCancellation, Error, Intake, service::Service};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use std::{env, time::Duration};

pub async fn run(stop: &DrainCancellation) -> Result<(), Error> {
    let get = |name| setting(name).map_err(|_| Error::InvalidConfig);
    let roles = get("WORKER_ROLES")?;
    let mut service = if roles == "outbox-dispatch" {
        None
    } else {
        Some(Service::new(&roles)?)
    };
    if env::vars_os().any(|(key, _)| key.as_encoded_bytes().starts_with(b"PG")) {
        return Err(Error::InvalidConfig);
    }
    let host = get("INVICTUS_WORKER_DB_HOST")?;
    let port = get("INVICTUS_WORKER_DB_PORT")?
        .parse::<u16>()
        .map_err(|_| Error::InvalidConfig)?;
    let user = get("INVICTUS_WORKER_DB_USER")?;
    let database = get("INVICTUS_WORKER_DB_DATABASE")?;
    if port == 0
        || !pg_name(&user)
        || !pg_name(&database)
        || user == "worker"
        || host.len() > 253
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
    {
        return Err(Error::InvalidConfig);
    }
    let bytes =
        regular("INVICTUS_WORKER_DB_PASSWORD_FILE", 4096).map_err(|_| Error::InvalidConfig)?;
    let password = std::str::from_utf8(bytes.strip_suffix(b"\n").unwrap_or(&bytes))
        .map_err(|_| Error::InvalidConfig)?;
    if password.is_empty() || password.contains(['\0', '\r', '\n']) {
        return Err(Error::InvalidConfig);
    }
    let ca = regular("INVICTUS_WORKER_DB_CA_FILE", 65536).map_err(|_| Error::InvalidConfig)?;
    let options = PgConnectOptions::new_without_pgpass()
        .host(&host)
        .port(port)
        .username(&user)
        .database(&database)
        .password(password)
        .ssl_mode(PgSslMode::VerifyFull)
        .ssl_root_cert_from_pem(ca)
        .application_name("invictus-worker");
    let pool = PgPoolOptions::new()
        // Keep connections available for other roles during four history and two wallet writes.
        .max_connections(if service.is_some() { 8 } else { 4 })
        .acquire_timeout(Duration::from_secs(3))
        .connect_with(options)
        .await?;
    let queue = Intake::new(pool.clone(), &database, &user, "worker")?;
    let queue = if service.is_none() {
        let dispatcher = queue.with_strict_dispatch();
        dispatcher.check_readiness().await?;
        dispatcher
    } else {
        let admitted: bool = sqlx::query_scalar(
            "SELECT pg_has_role(current_user,'worker','USAGE')
        AND NOT has_column_privilege(current_user,'system.outbox','dispatched_at','UPDATE')
        AND NOT has_column_privilege(current_user,'worker_job.control','owner','UPDATE')
        AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND rolcanlogin AND NOT
            (rolcreatedb OR rolcreaterole OR rolbypassrls OR rolsuper OR rolreplication))",
        )
        .fetch_one(&pool)
        .await?;
        if !admitted {
            return Err(Error::NotReady);
        }
        queue
    };
    let probes = crate::probes::Probes::bind().await?;

    let policy: Option<String> = sqlx::query_scalar(if service.is_none() {
        "SELECT value::text FROM worker_job.dispatch_settings WHERE key='worker.lease'"
    } else {
        "SELECT value::text FROM system.settings WHERE key='worker.lease'"
    })
    .fetch_optional(&pool)
    .await?;
    let drain = crate::intake::service::drain_ms(policy.as_deref())?;
    let serving = probes.serve(&pool);
    let work = async {
        if let Some(service) = &mut service {
            crate::intake::service::read_settings(&queue).await?;
            if !stop.stop_requested() {
                probes
                    .started
                    .store(true, std::sync::atomic::Ordering::Release);
            }
            return service
                .run(&queue, stop, Duration::from_millis(drain as u64))
                .await;
        }
        while !stop.stop_requested() {
            let wait = crate::intake::service::dispatch_pass(&queue, stop).await?;
            if !stop.stop_requested() {
                probes
                    .started
                    .store(true, std::sync::atomic::Ordering::Release);
                tokio::select! {_=tokio::time::sleep(wait)=>{},_=stop.cancelled()=>break}
            }
        }
        Ok::<_, Error>(())
    };
    tokio::pin!(work, serving);
    let result = tokio::select! {
        // Poll registration before any work can publish readiness.
        biased;
        signal=shutdown()=>{
            signal?;
            stop.request_stop();
            probes.started.store(false,std::sync::atomic::Ordering::Release);
            tokio::select!{
                result=&mut work=>result,
                result=&mut serving=>result,
                _=tokio::time::sleep(Duration::from_millis(drain as u64))=>Ok(()),
            }
        }
        result=&mut work=>result,
        result=&mut serving=>result,
    };
    result
}

async fn shutdown() -> Result<(), Error> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).map_err(|_| Error::NotReady)?;
        tokio::select! {
            signal=tokio::signal::ctrl_c()=>signal.map_err(|_|Error::NotReady),
            _=term.recv()=>Ok(()),
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await.map_err(|_| Error::NotReady)
}
