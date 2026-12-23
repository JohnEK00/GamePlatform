//! `f063_cost` (spec § 6, the F049 method: medians of [`RUNS`] runs after [`WARMUPS`]
//! warm-ups, the first warm-up being the cold column; absolute budgets). The feed rows are
//! re-runs of `f049_cost` and `f059_cost` (their budgets are unchanged; the deep-cursor row of
//! `f059_cost` now sends an opaque cursor through the HTTP path).

use std::hint::black_box;
use std::time::{Duration, Instant};

use webgame_server::feed_ids::FeedIdKey;

const WARMUPS: usize = 2;
const RUNS: usize = 9;

/// Encode + decode pairs per run.
const PAIRS: i64 = 100_000;
/// `from_secret` calls per run.
const KEYS: usize = 10_000;

fn median(mut v: Vec<Duration>) -> Duration {
    v.sort();
    v[v.len() / 2]
}

/// (cold, median) of [`RUNS`] timed runs of `f` after [`WARMUPS`] warm-ups.
fn measure(mut f: impl FnMut()) -> (Duration, Duration) {
    let mut cold = Duration::ZERO;
    let mut runs = Vec::with_capacity(RUNS);
    for k in 0..WARMUPS + RUNS {
        let start = Instant::now();
        f();
        let took = start.elapsed();
        if k == 0 {
            cold = took;
        } else if k >= WARMUPS {
            runs.push(took);
        }
    }
    (cold, median(runs))
}

fn ms(d: Duration) -> String {
    format!("{:.2}", d.as_secs_f64() * 1000.0)
}

#[test]
#[ignore]
fn f063_cost() {
    let key = FeedIdKey::from_secret("f063 cost secret, about as long as a real one: 0123456789");
    // Ids spread over the i64 range a real database uses (small and large).
    let base = 1_000_000_000i64;
    let pairs = measure(|| {
        for id in base..base + PAIRS {
            let t = key.encode(black_box(id));
            assert_eq!(key.decode(black_box(&t)), Some(id));
        }
    });
    let keys = measure(|| {
        for k in 0..KEYS {
            black_box(FeedIdKey::from_secret(black_box(if k % 2 == 0 {
                "a secret"
            } else {
                "another secret"
            })));
        }
    });

    let rows = [
        (
            "feed_ids encode + decode, 100,000 pairs (one key)",
            pairs,
            Duration::from_millis(400),
        ),
        (
            "FeedIdKey::from_secret, 10,000 times",
            keys,
            Duration::from_millis(100),
        ),
    ];
    println!("| Row | cold ms | median ms | budget ms |");
    println!("|---|---|---|---|");
    for (label, (cold, med), budget) in &rows {
        println!(
            "| {label} | {} | {} | {} |",
            ms(*cold),
            ms(*med),
            ms(*budget)
        );
    }
    println!(
        "per pair: {:.3} us; per key: {:.3} us",
        pairs.1.as_secs_f64() * 1e6 / PAIRS as f64,
        keys.1.as_secs_f64() * 1e6 / KEYS as f64
    );
    for (label, (_, med), budget) in &rows {
        assert!(med <= budget, "{label}: median {med:?} over {budget:?}");
    }
}
