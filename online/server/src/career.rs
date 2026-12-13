//! Career Level storage and XP rules.
//!
//! One career per random UUID v4. No accounts: the UUID is the bearer key. The
//! rules and the level table live in `src/career-config.json`, the same file the
//! web pages inline, so the page preview and the server can never drift apart.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::net::IpAddr;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const CONFIG_JSON: &str = include_str!("../../../src/career-config.json");

#[derive(Clone, Deserialize)]
struct Config {
    version: u32,
    levels: Vec<i64>,
    ranks: Vec<Rank>,
    awards: Awards,
    caps: Caps,
    #[serde(rename = "antiFarm")]
    anti_farm: AntiFarm,
}

#[derive(Clone, Deserialize)]
struct Rank {
    level: usize,
    name: String,
}

#[derive(Clone, Deserialize)]
struct Awards {
    #[serde(rename = "killBase")]
    kill_base: i64,
    #[serde(rename = "killTier")]
    kill_tier: i64,
    #[serde(rename = "killMassCap")]
    kill_mass_cap: f64,
    #[serde(rename = "killMassFactor")]
    kill_mass_factor: f64,
    #[serde(rename = "killCap")]
    kill_cap: i64,
    #[serde(rename = "firstBlood")]
    first_blood: i64,
    #[serde(rename = "top10")]
    top10: i64,
    #[serde(rename = "top3")]
    top3: i64,
    #[serde(rename = "top1")]
    top1: i64,
    #[serde(rename = "newBest")]
    new_best: i64,
    #[serde(rename = "survivalPer10")]
    survival_per10: i64,
    #[serde(rename = "survivalCap")]
    survival_cap: i64,
    length: BTreeMap<String, i64>,
}

#[derive(Clone, Deserialize)]
struct Caps {
    run: i64,
    #[serde(rename = "minDurationMs")]
    min_duration_ms: u64,
}

#[derive(Clone, Deserialize)]
struct AntiFarm {
    #[serde(rename = "repeatMultipliers")]
    repeat_multipliers: Vec<f64>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    best_length: u64,
    best_rank: u32,
    best_kills: u64,
    runs: u64,
    kills: u64,
    deaths: u64,
    seconds: u64,
    legends_killed: u64,
    last_killer_name: String,
    last_killer_skin: u32,
    length_milestones: Vec<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CareerView {
    pub uuid: String,
    pub xp: i64,
    pub level: u32,
    pub rank: String,
    pub xp_into: i64,
    pub xp_to_next: i64,
    pub unlocked: Vec<u32>,
    pub stats: Stats,
    pub config_version: u32,
    pub updated_at: String,
}

#[derive(Deserialize)]
pub struct LoadReq {
    pub uuid: String,
    #[serde(default)]
    pub create: bool,
    #[serde(default)]
    pub legacy: Option<Legacy>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Legacy {
    pub best_length: u64,
    pub best_kills: u64,
    pub runs: u64,
    pub kills: u64,
    pub seconds: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunReq {
    pub uuid: String,
    pub run_id: String,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub started_at: String,
    pub duration_ms: u64,
    pub length: u64,
    #[serde(default)]
    pub rank: u32,
    #[serde(default)]
    pub players: u32,
    #[serde(default)]
    pub death_cause: String,
    #[serde(default)]
    pub kills: Vec<Kill>,
    #[serde(default)]
    pub killer_name: String,
    #[serde(default)]
    pub killer_skin: u32,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kill {
    #[serde(default)]
    pub name: String,
    pub tier: i64,
    pub mass: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunView {
    pub career: CareerView,
    pub awarded_xp: i64,
    pub duplicate: bool,
}

pub struct CareerError {
    pub status: StatusCode,
    pub message: String,
}

impl CareerError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self { status, message: message.into() }
    }
    fn bad(message: impl Into<String>) -> Self { Self::new(StatusCode::BAD_REQUEST, message) }
    fn not_found() -> Self { Self::new(StatusCode::NOT_FOUND, "career not found") }
    fn too_many() -> Self { Self::new(StatusCode::TOO_MANY_REQUESTS, "too many requests") }
    fn internal(message: impl std::fmt::Display) -> Self {
        eprintln!("career: {message}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "career database error")
    }
}

pub struct Career {
    db: Mutex<Connection>,
    cfg: Config,
    hits: Mutex<HashMap<IpAddr, VecDeque<Instant>>>,
}

impl Career {
    pub fn new(path: &str) -> Result<Self, String> {
        let cfg: Config = serde_json::from_str(CONFIG_JSON)
            .map_err(|e| format!("career-config.json: {e}"))?;
        if cfg.levels.len() < 50 {
            return Err("career-config.json: levels must hold 50 entries".into());
        }
        if let Some(parent) = Path::new(path).parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("create {}: {e}", parent.display()))?;
            }
        }
        let conn = Connection::open(path).map_err(|e| format!("open {path}: {e}"))?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|e| format!("busy_timeout: {e}"))?;
        // journal_mode returns a row; read it so execute_batch cannot complain.
        conn.query_row("PRAGMA journal_mode=WAL", [], |_| Ok(()))
            .map_err(|e| format!("WAL: {e}"))?;
        conn.execute_batch(
            "PRAGMA synchronous=NORMAL;
             CREATE TABLE IF NOT EXISTS careers (
                 uuid TEXT PRIMARY KEY,
                 xp INTEGER NOT NULL,
                 level INTEGER NOT NULL,
                 unlocked TEXT NOT NULL,
                 stats TEXT NOT NULL,
                 config_version INTEGER NOT NULL,
                 created_at TEXT NOT NULL DEFAULT (datetime('now')),
                 updated_at TEXT NOT NULL DEFAULT (datetime('now'))
             );
             CREATE TABLE IF NOT EXISTS runs (
                 run_id TEXT PRIMARY KEY,
                 career_uuid TEXT NOT NULL,
                 mode TEXT NOT NULL,
                 started_at TEXT NOT NULL,
                 duration_ms INTEGER NOT NULL,
                 length INTEGER NOT NULL,
                 rank INTEGER NOT NULL,
                 players INTEGER NOT NULL,
                 death_cause TEXT NOT NULL,
                 kills TEXT NOT NULL,
                 xp INTEGER NOT NULL,
                 config_version INTEGER NOT NULL,
                 created_at TEXT NOT NULL DEFAULT (datetime('now'))
             );
             CREATE INDEX IF NOT EXISTS runs_career ON runs(career_uuid);",
        )
        .map_err(|e| format!("schema: {e}"))?;
        Ok(Self {
            db: Mutex::new(conn),
            cfg,
            hits: Mutex::new(HashMap::new()),
        })
    }

    /// A small per-IP brake for the two write/read endpoints. 30 requests a minute.
    fn allow(&self, ip: IpAddr) -> bool {
        let mut hits = match self.hits.lock() { Ok(h) => h, Err(_) => return false };
        let now = Instant::now();
        let q = hits.entry(ip).or_default();
        while q.front().is_some_and(|t| now.duration_since(*t) >= Duration::from_secs(60)) {
            q.pop_front();
        }
        if q.len() >= 30 {
            false
        } else {
            q.push_back(now);
            true
        }
    }

    pub fn load(&self, ip: IpAddr, req: LoadReq) -> Result<CareerView, CareerError> {
        if !self.allow(ip) { return Err(CareerError::too_many()); }
        let uuid = canonical_uuid(&req.uuid)?;
        let conn = self.db.lock().map_err(|_| CareerError::internal("database lock"))?;
        ensure_career(&conn, &uuid, req.create, req.legacy, &self.cfg)?;
        read_career(&conn, &uuid, &self.cfg)?.
            ok_or_else(CareerError::not_found)
    }

    pub fn run(&self, ip: IpAddr, req: RunReq) -> Result<RunView, CareerError> {
        if !self.allow(ip) { return Err(CareerError::too_many()); }
        let uuid = canonical_uuid(&req.uuid)?;
        let run_id = canonical_uuid(&req.run_id)?;
        if req.kills.len() > 64 { return Err(CareerError::bad("too many kills")); }
        let mut conn = self.db.lock().map_err(|_| CareerError::internal("database lock"))?;
        let tx = conn.transaction().map_err(CareerError::internal)?;
        let Some(career) = read_career(&tx, &uuid, &self.cfg)? else {
            return Err(CareerError::not_found());
        };
        let duplicate: bool = tx
            .query_row("SELECT EXISTS(SELECT 1 FROM runs WHERE run_id=?1)", [&run_id], |r| {
                r.get::<_, i64>(0)
            })
            .map_err(CareerError::internal)? != 0;
        if duplicate {
            let current = read_career(&tx, &uuid, &self.cfg)?
                .ok_or_else(CareerError::not_found)?;
            return Ok(RunView { career: current, awarded_xp: 0, duplicate: true });
        }

        let awarded = award(&self.cfg, &career.stats, &req);
        let new_xp = career.xp + awarded;
        let (level, _, _) = level_for(&self.cfg, new_xp);
        let unlocked: Vec<u32> = (1..=level).collect();
        let stats = updated_stats(&career.stats, &self.cfg, &req);
        let stats_json = serde_json::to_string(&stats).map_err(CareerError::internal)?;
        let unlocked_json = serde_json::to_string(&unlocked).map_err(CareerError::internal)?;
        tx.execute(
            "UPDATE careers SET xp=?1, level=?2, unlocked=?3, stats=?4,
                 config_version=?5, updated_at=datetime('now') WHERE uuid=?6",
            params![new_xp, level as i64, unlocked_json, stats_json, self.cfg.version, uuid],
        )
        .map_err(CareerError::internal)?;
        let kills_json = serde_json::to_string(&req.kills).map_err(CareerError::internal)?;
        tx.execute(
            "INSERT INTO runs
                 (run_id, career_uuid, mode, started_at, duration_ms, length, rank,
                  players, death_cause, kills, xp, config_version)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            params![run_id, uuid, req.mode, req.started_at, req.duration_ms as i64,
                    req.length as i64, req.rank as i64, req.players as i64,
                    req.death_cause, kills_json, awarded, self.cfg.version],
        )
        .map_err(CareerError::internal)?;
        tx.commit().map_err(CareerError::internal)?;
        let career = read_career(&conn, &uuid, &self.cfg)?
            .ok_or_else(CareerError::not_found)?;
        Ok(RunView { career, awarded_xp: awarded, duplicate: false })
    }
}

fn canonical_uuid(s: &str) -> Result<String, CareerError> {
    let u = Uuid::parse_str(s.trim()).map_err(|_| CareerError::bad("invalid uuid"))?;
    if u.get_version_num() != 4 {
        return Err(CareerError::bad("uuid must be version 4"));
    }
    Ok(u.hyphenated().to_string())
}

fn ensure_career(
    conn: &Connection,
    uuid: &str,
    create: bool,
    legacy: Option<Legacy>,
    cfg: &Config,
) -> Result<(), CareerError> {
    let exists: bool = conn
        .query_row("SELECT EXISTS(SELECT 1 FROM careers WHERE uuid=?1)", [uuid], |r| {
            r.get::<_, i64>(0)
        })
        .map_err(CareerError::internal)? != 0;
    if exists { return Ok(()); }
    if !create { return Err(CareerError::not_found()); }

    let stats = Stats {
        best_length: legacy.as_ref().map_or(0, |l| l.best_length),
        best_kills: legacy.as_ref().map_or(0, |l| l.best_kills),
        runs: legacy.as_ref().map_or(0, |l| l.runs),
        kills: legacy.as_ref().map_or(0, |l| l.kills),
        seconds: legacy.as_ref().map_or(0, |l| l.seconds),
        ..Stats::default()
    };
    let stats_json = serde_json::to_string(&stats).map_err(CareerError::internal)?;
    conn.execute(
        "INSERT INTO careers
             (uuid, xp, level, unlocked, stats, config_version, created_at, updated_at)
         VALUES (?1, 0, 1, '[1]', ?2, ?3, datetime('now'), datetime('now'))",
        params![uuid, stats_json, cfg.version],
    )
    .map_err(CareerError::internal)?;
    Ok(())
}

fn read_career(conn: &Connection, uuid: &str, cfg: &Config) -> Result<Option<CareerView>, CareerError> {
    let row = conn
        .query_row(
            "SELECT xp, unlocked, stats, config_version, updated_at FROM careers WHERE uuid=?1",
            [uuid],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, u32>(3)?,
                    r.get::<_, String>(4)?,
                ))
            },
        )
        .optional()
        .map_err(CareerError::internal)?;
    let Some((xp, unlocked_json, stats_json, config_version, updated_at)) = row else {
        return Ok(None);
    };
    let unlocked: Vec<u32> = serde_json::from_str(&unlocked_json).unwrap_or_default();
    let stats: Stats = serde_json::from_str(&stats_json).unwrap_or_default();
    let (level, xp_into, xp_to_next) = level_for(cfg, xp);
    Ok(Some(CareerView {
        uuid: uuid.to_string(),
        xp,
        level,
        rank: rank_for(cfg, level),
        xp_into,
        xp_to_next,
        unlocked,
        stats,
        config_version,
        updated_at,
    }))
}

fn level_for(cfg: &Config, xp: i64) -> (u32, i64, i64) {
    let mut idx = 0usize;
    for (i, total) in cfg.levels.iter().enumerate() {
        if xp >= *total { idx = i; } else { break; }
    }
    let start = cfg.levels[idx];
    let next = cfg.levels.get(idx + 1).map_or(0, |v| v - start);
    (idx as u32 + 1, xp - start, next)
}

fn rank_for(cfg: &Config, level: u32) -> String {
    let mut name = cfg.ranks.first().map_or("Drifter", |r| r.name.as_str()).to_string();
    for r in &cfg.ranks {
        if level as usize >= r.level { name = r.name.clone(); }
    }
    name
}

fn award(cfg: &Config, stats: &Stats, req: &RunReq) -> i64 {
    if req.duration_ms < cfg.caps.min_duration_ms { return 0; }
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut total = 0i64;
    for k in &req.kills {
        let key = k.name.trim().to_lowercase();
        let n = *seen.get(&key).unwrap_or(&0);
        seen.insert(key, n + 1);
        let mult = cfg.anti_farm.repeat_multipliers.get(n.min(3)).copied().unwrap_or(0.0);
        let tier = k.tier.clamp(0, 4);
        let bonus = (cfg.awards.kill_mass_factor * k.mass.max(0.0).sqrt())
            .round()
            .min(cfg.awards.kill_mass_cap) as i64;
        let raw = cfg.awards.kill_base + cfg.awards.kill_tier * tier + bonus;
        let value = raw.min(cfg.awards.kill_cap);
        total += (value as f64 * mult).round() as i64;
    }
    if !req.kills.is_empty() { total += cfg.awards.first_blood; }
    if req.rank == 1 { total += cfg.awards.top1; }
    else if (1..=3).contains(&req.rank) { total += cfg.awards.top3; }
    else if (1..=10).contains(&req.rank) { total += cfg.awards.top10; }
    if req.length > stats.best_length { total += cfg.awards.new_best; }
    total += ((req.duration_ms / 10_000) as i64).min(cfg.awards.survival_cap)
        * cfg.awards.survival_per10;
    for (key, value) in &cfg.awards.length {
        if let Ok(threshold) = key.parse::<u64>() {
            if req.length >= threshold
                && !stats.length_milestones.contains(&(threshold as u32))
            {
                total += value;
            }
        }
    }
    total.clamp(0, cfg.caps.run)
}

fn updated_stats(stats: &Stats, cfg: &Config, req: &RunReq) -> Stats {
    let mut s = stats.clone();
    s.runs += 1;
    s.kills += req.kills.len() as u64;
    s.deaths += 1;
    s.seconds += req.duration_ms / 1000;
    s.best_length = s.best_length.max(req.length);
    s.best_kills = s.best_kills.max(req.kills.len() as u64);
    if req.rank > 0 {
        s.best_rank = if s.best_rank == 0 { req.rank } else { s.best_rank.min(req.rank) };
    }
    s.legends_killed += req.kills.iter().filter(|k| k.tier == 4).count() as u64;
    s.last_killer_skin = req.killer_skin;
    s.last_killer_name = if req.killer_name.trim().is_empty() {
        "The edge".to_string()
    } else {
        req.killer_name.trim().chars().take(32).collect()
    };
    if req.duration_ms >= cfg.caps.min_duration_ms {
        for key in cfg.awards.length.keys() {
            if let Ok(threshold) = key.parse::<u32>() {
                if req.length >= threshold as u64 && !s.length_milestones.contains(&threshold) {
                    s.length_milestones.push(threshold);
                }
            }
        }
        s.length_milestones.sort_unstable();
    }
    s
}
