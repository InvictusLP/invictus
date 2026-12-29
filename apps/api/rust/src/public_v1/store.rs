//! One read path over both drivers: every statement of a read runs in one read-only snapshot and answers rows as JSON.
use serde::de::DeserializeOwned;
use sqlx::{Arguments, AssertSqlSafe, postgres::PgArguments};

use super::{
    ALLOW_POLICIES, REFUSE_FILTERING, ReadError, Store, account::Caller, read_transaction,
};

pub(super) const SET_PRINCIPAL: &str = "SELECT set_config('app.principal_id', $1::text, true)";

/// A bound value. A statement casts text it reads as another type (`$1::text::numeric`), so both drivers send text.
#[derive(Clone, Debug)]
pub(super) enum Param {
    Text(Option<String>),
    Texts(Vec<String>),
    Integer(i64),
    Bytes(Option<Vec<u8>>),
}

impl From<&str> for Param {
    fn from(value: &str) -> Self {
        Self::Text(Some(value.to_owned()))
    }
}

/// A statement and its values. `sql` is written by this crate and never holds a value of the request.
pub(super) struct Statement {
    pub(super) sql: String,
    pub(super) params: Vec<Param>,
    policed: bool,
}

impl Statement {
    pub(super) fn new(sql: impl Into<String>, params: Vec<Param>) -> Self {
        Self {
            sql: sql.into(),
            params,
            policed: false,
        }
    }

    /// A read of a table whose row policies let this role see every row (`market.candle_coverage`: `read USING (true)`).
    /// Any other read of a table with policies is refused, see `REFUSE_FILTERING`.
    pub(super) fn policed(sql: impl Into<String>, params: Vec<Param>) -> Self {
        Self {
            policed: true,
            ..Self::new(sql, params)
        }
    }

    pub(super) fn arguments(&self) -> Result<PgArguments, ReadError> {
        let mut arguments = PgArguments::default();
        for param in &self.params {
            match param {
                Param::Text(value) => arguments.add(value),
                Param::Texts(value) => arguments.add(value),
                Param::Integer(value) => arguments.add(value),
                Param::Bytes(value) => arguments.add(value),
            }
            .map_err(|_| ReadError::RefusedValue)?;
        }
        Ok(arguments)
    }

    /// The statement with each row as one JSON text, in the statement's own order.
    fn wrapped(&self) -> String {
        format!(
            "SELECT row_to_json(answer)::text FROM ({}) AS answer",
            self.sql
        )
    }
}

pub(super) fn parse<T: DeserializeOwned>(rows: &[String]) -> Result<Vec<T>, ReadError> {
    rows.iter().map(|row| parse_one(row)).collect()
}

pub(super) fn parse_one<T: DeserializeOwned>(row: &str) -> Result<T, ReadError> {
    serde_json::from_str(row).map_err(|_| ReadError::InvalidOutput)
}

impl Store {
    /// Runs the statements in order in one snapshot and gives each one's rows.
    pub(super) async fn read<const N: usize>(
        &self,
        statements: [Statement; N],
    ) -> Result<[Vec<String>; N], ReadError> {
        self.run(None, statements).await
    }

    /// `read`, scoped to one account for as long as the transaction lives: row security is on for every statement and
    /// shows that principal's rows and no others.
    pub(super) async fn read_as<const N: usize>(
        &self,
        caller: &Caller,
        statements: [Statement; N],
    ) -> Result<[Vec<String>; N], ReadError> {
        self.run(Some(caller), statements).await
    }

    async fn run<const N: usize>(
        &self,
        caller: Option<&Caller>,
        statements: [Statement; N],
    ) -> Result<[Vec<String>; N], ReadError> {
        let principal = caller.map(|c| c.principal.as_str());
        let mut answers = [const { Vec::new() }; N];
        match self {
            Self::Sqlx(pool) => {
                let mut tx = read_transaction(pool).await?;
                if let Some(principal) = principal {
                    sqlx::query(ALLOW_POLICIES).execute(&mut *tx).await?;
                    sqlx::query(SET_PRINCIPAL)
                        .bind(principal)
                        .execute(&mut *tx)
                        .await?;
                }
                if let Some(subject) = caller.and_then(|c| c.telegram_subject.as_deref()) {
                    super::internal::verify_link(&mut tx, subject, false).await?;
                }
                for (statement, answer) in statements.iter().zip(&mut answers) {
                    if statement.policed && principal.is_none() {
                        sqlx::query(ALLOW_POLICIES).execute(&mut *tx).await?;
                    }
                    let sql = AssertSqlSafe(statement.wrapped());
                    let query = sqlx::query_scalar_with(sql, statement.arguments()?);
                    *answer = query.fetch_all(&mut *tx).await?;
                    if statement.policed && principal.is_none() {
                        sqlx::query(REFUSE_FILTERING).execute(&mut *tx).await?;
                    }
                }
                tx.commit().await?;
            }
            #[cfg(feature = "public-runtime")]
            Self::Pinned(reader) => {
                let mut client = reader.client.lock().await;
                let tx = reader.transaction(&mut client).await?;
                if let Some(principal) = principal {
                    tx.batch_execute(ALLOW_POLICIES).await?;
                    tx.execute(SET_PRINCIPAL, &[&principal]).await?;
                }
                for (statement, answer) in statements.iter().zip(&mut answers) {
                    if statement.policed && principal.is_none() {
                        tx.batch_execute(ALLOW_POLICIES).await?;
                    }
                    let params: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = statement
                        .params
                        .iter()
                        .map(|param| match param {
                            Param::Text(value) => value as _,
                            Param::Texts(value) => value as _,
                            Param::Integer(value) => value as _,
                            Param::Bytes(value) => value as _,
                        })
                        .collect();
                    *answer = tx
                        .query(&statement.wrapped(), &params)
                        .await?
                        .iter()
                        .map(|row| row.try_get(0))
                        .collect::<Result<_, _>>()?;
                    if statement.policed && principal.is_none() {
                        tx.batch_execute(REFUSE_FILTERING).await?;
                    }
                }
                tx.commit().await?;
            }
        }
        Ok(answers)
    }
}
