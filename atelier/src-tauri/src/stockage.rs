//! Où vivent les extraits et les réglages, sur le PC.
//!
//! <données de l'appli>/extraits/<id>/original.<ext>   le son tel que capturé (jamais modifié)
//! <données de l'appli>/extraits/<id>/meta.json        source, découpe, transcription, statut
//! <config de l'appli>/reglages.json                   dépôt gunble, ffmpeg, contributeur

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Reglages {
    /// Adresse du dépôt gunble ; vide = https://github.com/OFLIN-BJ/gunble.git
    #[serde(default)]
    pub depot_url: String,
    /// Chemin de ffmpeg ; vide = chercher dans le PATH
    #[serde(default)]
    pub ffmpeg: String,
    /// Nom inscrit dans metadata.contributor
    #[serde(default)]
    pub contributeur: String,
}

/// Identifiant d'extrait : date-heure + 6 caractères aléatoires (ex. 20261216-105553-f047ac).
pub fn nouvel_id() -> String {
    format!(
        "{}-{}",
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        &uuid::Uuid::new_v4().simple().to_string()[..6]
    )
}

pub fn dossier_extraits(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("dossier de données introuvable")
        .join("extraits")
}

pub fn dossier_extrait(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    // l'id vient de l'interface : on refuse tout ce qui pourrait sortir du dossier
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("identifiant d'extrait invalide".into());
    }
    let d = dossier_extraits(app).join(id);
    if !d.is_dir() {
        return Err(format!("extrait {id} introuvable"));
    }
    Ok(d)
}

fn fichier_reglages(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .expect("dossier de configuration introuvable")
        .join("reglages.json")
}

pub fn lire_reglages(app: &AppHandle) -> Reglages {
    fs::read_to_string(fichier_reglages(app))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

pub fn ecrire_reglages(app: &AppHandle, r: &Reglages) -> Result<(), String> {
    let f = fichier_reglages(app);
    if let Some(p) = f.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    fs::write(f, serde_json::to_string_pretty(r).unwrap()).map_err(|e| e.to_string())
}

pub fn lire_meta(dossier: &Path) -> Result<Value, String> {
    let t = fs::read_to_string(dossier.join("meta.json")).map_err(|e| e.to_string())?;
    serde_json::from_str(&t).map_err(|e| e.to_string())
}

pub fn ecrire_meta(dossier: &Path, meta: &Value) -> Result<(), String> {
    let tmp = dossier.join("meta.json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(meta).unwrap()).map_err(|e| e.to_string())?;
    fs::rename(tmp, dossier.join("meta.json")).map_err(|e| e.to_string())
}

pub fn fichier_original(dossier: &Path, meta: &Value) -> PathBuf {
    dossier.join(meta["fichier"].as_str().unwrap_or("original.webm"))
}
