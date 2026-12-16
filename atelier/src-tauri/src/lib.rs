//! Atelier — environnement d'édition linguistique de Gunble.

mod export;
mod outils;
mod serveur;
mod stockage;

use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

// ------------------------------------------------------------------ extraits

#[tauri::command]
fn lister_extraits(app: AppHandle) -> Vec<Value> {
    let mut liste: Vec<Value> = fs::read_dir(stockage::dossier_extraits(&app))
        .map(|d| {
            d.flatten()
                .filter_map(|e| stockage::lire_meta(&e.path()).ok())
                .collect()
        })
        .unwrap_or_default();
    liste.sort_by(|a, b| b["id"].as_str().cmp(&a["id"].as_str()));
    liste
}

#[tauri::command]
fn audio_extrait(app: AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    let dossier = stockage::dossier_extrait(&app, &id)?;
    let meta = stockage::lire_meta(&dossier)?;
    let octets = fs::read(stockage::fichier_original(&dossier, &meta)).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(octets))
}

/// L'interface renvoie la fiche complète ; les champs gérés par l'Atelier sont protégés.
#[tauri::command]
fn enregistrer_extrait(app: AppHandle, id: String, meta: Value) -> Result<Value, String> {
    let dossier = stockage::dossier_extrait(&app, &id)?;
    let ancien = stockage::lire_meta(&dossier)?;
    let mut nouveau = meta;
    for protege in ["id", "fichier", "type_mime", "recu_le", "source", "export", "publication"] {
        nouveau[protege] = ancien[protege].clone();
    }
    if ancien["statut"] == "publie" || ancien["statut"] == "exporte" {
        // une fiche modifiée après export doit être réexportée
        nouveau["statut"] = json!("modifie");
    }
    stockage::ecrire_meta(&dossier, &nouveau)?;
    Ok(nouveau)
}

#[tauri::command]
fn supprimer_extrait(app: AppHandle, id: String) -> Result<(), String> {
    let dossier = stockage::dossier_extrait(&app, &id)?;
    fs::remove_dir_all(dossier).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ réglages, ffmpeg

#[tauri::command]
fn lire_reglages(app: AppHandle) -> stockage::Reglages {
    stockage::lire_reglages(&app)
}

#[tauri::command]
fn ecrire_reglages(app: AppHandle, reglages: stockage::Reglages) -> Result<(), String> {
    stockage::ecrire_reglages(&app, &reglages)
}

#[tauri::command]
fn etat_ffmpeg(app: AppHandle) -> Value {
    let r = stockage::lire_reglages(&app);
    outils::etat_ffmpeg(&outils::chemin_ffmpeg(&r.ffmpeg))
}

#[tauri::command]
async fn choisir_dossier(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .set_title("Choisis ton clone du dépôt gunble")
        .blocking_pick_folder()
        .map(|p| p.to_string())
}

fn depot_gunble(app: &AppHandle) -> Result<PathBuf, String> {
    let r = stockage::lire_reglages(app);
    let d = PathBuf::from(r.depot_gunble.trim());
    if r.depot_gunble.trim().is_empty() || !d.join("schema").join("phrase.schema.json").is_file() {
        return Err("Indique ton clone du dépôt gunble dans les réglages (dossier qui contient schema/ et data/).".into());
    }
    Ok(d)
}

#[tauri::command]
fn etat_depot(app: AppHandle) -> Value {
    match depot_gunble(&app) {
        Ok(d) => {
            let branche = outils::git(&d, &["branch", "--show-current"]).unwrap_or_default();
            json!({"ok": true, "chemin": d.to_string_lossy(), "branche": branche})
        }
        Err(e) => json!({"ok": false, "erreur": e}),
    }
}

/// Le dictionnaire du clone local s'il existe (plus frais et disponible hors ligne).
#[tauri::command]
fn dictionnaire_local(app: AppHandle) -> Option<String> {
    let d = depot_gunble(&app).ok()?;
    fs::read_to_string(d.join("dist").join("v1").join("dictionnaire.json")).ok()
}

#[tauri::command]
fn ouvrir_lien(url: String) -> Result<(), String> {
    outils::ouvrir_lien(&url)
}

// ------------------------------------------------------------------ rendu audio

fn filtres(meta: &Value) -> Vec<String> {
    let mut f = Vec::new();
    if meta["edition"]["debruitage"].as_bool().unwrap_or(false) {
        f.push("highpass=f=70".to_string());
        f.push("afftdn=nf=-25".to_string());
    }
    if meta["edition"]["volume"].as_bool().unwrap_or(false) {
        f.push("loudnorm=I=-18:TP=-2:LRA=11".to_string());
    }
    f
}

fn bornes(meta: &Value) -> (f64, Option<f64>) {
    let debut = meta["edition"]["debut"].as_f64().unwrap_or(0.0).max(0.0);
    let fin = meta["edition"]["fin"].as_f64().filter(|f| *f > debut);
    (debut, fin)
}

/// Écoute du résultat traité par ffmpeg (découpe + débruitage + volume), sans rien exporter.
#[tauri::command]
async fn apercu_traite(app: AppHandle, id: String, meta: Value) -> Result<tauri::ipc::Response, String> {
    let r = stockage::lire_reglages(&app);
    let dossier = stockage::dossier_extrait(&app, &id)?;
    let original = stockage::fichier_original(&dossier, &stockage::lire_meta(&dossier)?);
    let sortie = std::env::temp_dir().join(format!("atelier-apercu-{id}.ogg"));
    let (debut, fin) = bornes(&meta);
    outils::ffmpeg_rendu(&outils::chemin_ffmpeg(&r.ffmpeg), &original, &sortie, debut, fin, &filtres(&meta))?;
    let octets = fs::read(&sortie).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&sortie);
    Ok(tauri::ipc::Response::new(octets))
}

// ------------------------------------------------------------------ export, publication

/// Écrit le YAML et le son dans le clone gunble.
/// `audio_wav` : rendu fait par l'interface quand ffmpeg est absent.
#[tauri::command]
async fn exporter_extrait(app: AppHandle, id: String, audio_wav: Option<Vec<u8>>) -> Result<Value, String> {
    let depot = depot_gunble(&app)?;
    let r = stockage::lire_reglages(&app);
    let dossier = stockage::dossier_extrait(&app, &id)?;
    let mut meta = stockage::lire_meta(&dossier)?;
    let langue = meta["langue"].as_str().unwrap_or("gun").to_string();
    if !langue.chars().all(|c| c.is_ascii_lowercase()) {
        return Err("code de langue invalide".into());
    }
    let id_phrase = export::identifiant(&meta);
    let ffmpeg = outils::chemin_ffmpeg(&r.ffmpeg);
    let avec_ffmpeg = outils::etat_ffmpeg(&ffmpeg)["opus"].as_bool().unwrap_or(false);
    let ext = if avec_ffmpeg { "ogg" } else { "wav" };
    let (rel_yaml, rel_audio) = export::chemins(&langue, &id_phrase, ext);

    let contenu = export::yaml(&meta, &id_phrase, &rel_audio, &r.contributeur)?;
    let chemin_audio = depot.join(&rel_audio);
    let chemin_yaml = depot.join(&rel_yaml);
    for f in [&chemin_audio, &chemin_yaml] {
        if let Some(p) = f.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
    }

    if avec_ffmpeg {
        let original = stockage::fichier_original(&dossier, &meta);
        let (debut, fin) = bornes(&meta);
        outils::ffmpeg_rendu(&ffmpeg, &original, &chemin_audio, debut, fin, &filtres(&meta))?;
    } else {
        let wav = audio_wav.ok_or("ffmpeg absent : l'interface doit fournir le son (WAV)")?;
        fs::write(&chemin_audio, wav).map_err(|e| e.to_string())?;
    }
    fs::write(&chemin_yaml, contenu).map_err(|e| e.to_string())?;

    // Ancien export sous un autre nom (ex. passage de .wav à .ogg) : on le retire.
    if let Some(ancien) = meta["export"]["audio"].as_str() {
        if ancien != rel_audio {
            let _ = fs::remove_file(depot.join(ancien));
        }
    }
    meta["statut"] = json!("exporte");
    meta["export"] = json!({
        "id_phrase": id_phrase,
        "yaml": rel_yaml,
        "audio": rel_audio,
        "le": chrono::Local::now().to_rfc3339()
    });
    stockage::ecrire_meta(&dossier, &meta)?;
    Ok(meta)
}

/// Branche → commit des fichiers exportés → push → ouvre la page de PR sur GitHub.
/// La fusion se fait toujours à la main, sur GitHub, après relecture.
#[tauri::command]
async fn publier(app: AppHandle) -> Result<Value, String> {
    let depot = depot_gunble(&app)?;
    let extraits: Vec<(PathBuf, Value)> = fs::read_dir(stockage::dossier_extraits(&app))
        .map_err(|e| e.to_string())?
        .flatten()
        .filter_map(|e| stockage::lire_meta(&e.path()).ok().map(|m| (e.path(), m)))
        .filter(|(_, m)| m["statut"] == "exporte")
        .collect();
    let mut fichiers: Vec<String> = Vec::new();
    for (_, m) in &extraits {
        for cle in ["yaml", "audio"] {
            if let Some(f) = m["export"][cle].as_str() {
                if depot.join(f).is_file() {
                    fichiers.push(f.to_string());
                }
            }
        }
    }
    if fichiers.is_empty() {
        return Err("Rien à publier : exporte d'abord des extraits.".into());
    }

    let depart = outils::git(&depot, &["branch", "--show-current"])?;
    let branche = format!("atelier/{}", chrono::Local::now().format("%Y%m%d-%H%M%S"));
    outils::git(&depot, &["switch", "-c", &branche])?;
    let resultat = (|| -> Result<(), String> {
        let mut args = vec!["add", "--"];
        args.extend(fichiers.iter().map(String::as_str));
        outils::git(&depot, &args)?;
        let message = format!("atelier : {} extrait(s) du {}", extraits.len(), chrono::Local::now().format("%Y-%m-%d"));
        outils::git(&depot, &["commit", "-m", &message])?;
        outils::git(&depot, &["push", "-u", "origin", &branche])?;
        Ok(())
    })();
    let _ = outils::git(&depot, &["switch", &depart]);
    resultat?;

    let remote = outils::git(&depot, &["remote", "get-url", "origin"]).unwrap_or_default();
    let url = outils::url_github(&remote)
        .map(|base| format!("{base}/compare/{depart}...{branche}?expand=1"));
    if let Some(u) = &url {
        let _ = outils::ouvrir_lien(u);
    }
    for (dossier, mut m) in extraits {
        m["statut"] = json!("publie");
        m["publication"] = json!({"branche": branche, "le": chrono::Local::now().to_rfc3339()});
        let _ = stockage::ecrire_meta(&dossier, &m);
    }
    Ok(json!({"branche": branche, "url": url, "fichiers": fichiers.len()}))
}

// ------------------------------------------------------------------ démarrage

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            std::fs::create_dir_all(stockage::dossier_extraits(app.handle()))?;
            serveur::demarrer(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            lister_extraits,
            audio_extrait,
            enregistrer_extrait,
            supprimer_extrait,
            lire_reglages,
            ecrire_reglages,
            etat_ffmpeg,
            choisir_dossier,
            etat_depot,
            dictionnaire_local,
            ouvrir_lien,
            apercu_traite,
            exporter_extrait,
            publier
        ])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de l'Atelier");
}
