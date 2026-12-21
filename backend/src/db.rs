//! Database pool creation and migrations.

use std::str::FromStr;
use std::time::Duration;

use sqlx::SqlitePool;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};

/// Connections in a file database's pool (an in-memory database uses one). Review 14 H1:
/// `SEARCH_CONCURRENCY` must stay below it.
pub const POOL_SIZE: u32 = 8;

/// F049: `PRAGMA mmap_size` of every file-database connection (address space, not memory: the
/// OS page cache backs it). With the 2 MiB per-connection page cache alone, a pool connection
/// that had just run a large sorting statement (a snapshot refresh, the trending refresh) stayed
/// about 3x slower on random-access statements until its cache was released: the F036 tag0
/// total took about 570 ms on it against 210 ms on the others, and the pool hands that
/// connection out first. Memory-mapped reads remove the effect and roughly halve the search,
/// feed and tag page costs (`tests/f049.rs` `f049_cost`).
pub const MMAP_SIZE: u64 = 256 * 1024 * 1024;

pub async fn connect(database_url: &str) -> anyhow::Result<SqlitePool> {
    let in_memory = database_url.contains(":memory:");
    let mut opts = SqliteConnectOptions::from_str(database_url)?
        .create_if_missing(true)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(10));
    if !in_memory {
        opts = opts
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .pragma("mmap_size", MMAP_SIZE.to_string());
        if let Some(parent) = opts.get_filename().parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent)?;
        }
    }
    let max = if in_memory { 1 } else { POOL_SIZE };
    let pool = SqlitePoolOptions::new()
        .max_connections(max)
        .connect_with(opts)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    optimize(&pool, true).await;
    Ok(pool)
}

/// `PRAGMA optimize` (N1): keeps `sqlite_stat1` current so the planner has statistics.
/// `startup` uses `0x10002` (check every table, as recommended for a freshly opened database);
/// periodic runs use the default mask, which only re-analyzes tables that changed enough.
/// `analysis_limit` bounds the cost on large tables. Failures are logged, never fatal.
pub async fn optimize(pool: &SqlitePool, startup: bool) {
    let res: sqlx::Result<()> = async {
        let mut conn = pool.acquire().await?;
        sqlx::query("PRAGMA analysis_limit = 1000")
            .execute(&mut *conn)
            .await?;
        let sql = if startup {
            "PRAGMA optimize = 0x10002"
        } else {
            "PRAGMA optimize"
        };
        sqlx::query(sql).execute(&mut *conn).await?;
        Ok(())
    }
    .await;
    if let Err(e) = res {
        tracing::warn!(error = %e, "PRAGMA optimize failed");
    }
}
