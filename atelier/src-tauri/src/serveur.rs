//! Petit serveur local qui reçoit les extraits envoyés par l'extension.
//!
//! - n'écoute que sur 127.0.0.1 (jamais sur le réseau) ;
//! - n'accepte les envois que depuis une extension de navigateur (en-tête Origin),
//!   pour qu'aucun site web ouvert dans le navigateur ne puisse en déposer.

use crate::{stockage, veille};
use base64::Engine;
use serde_json::{json, Value};
use std::io::{Cursor, Read};
use tauri::{AppHandle, Emitter};
use tiny_http::{Header, Method, Request, Response, Server};

pub const PORT: u16 = 47321;
const TAILLE_MAX: u64 = 200 * 1024 * 1024;

type Reponse = Response<Cursor<Vec<u8>>>;

pub fn demarrer(app: AppHandle) {
    std::thread::spawn(move || {
        let serveur = match Server::http(("127.0.0.1", PORT)) {
            Ok(s) => s,
            Err(e) => {
                let _ = app.emit(
                    "serveur-erreur",
                    format!("port {PORT} indisponible ({e}) : l'Atelier est-il déjà ouvert ?"),
                );
                return;
            }
        };
        for mut req in serveur.incoming_requests() {
            let rep = traiter(&app, &mut req);
            let _ = req.respond(rep);
        }
    });
}

fn entete(nom: &str, valeur: &str) -> Header {
    Header::from_bytes(nom.as_bytes(), valeur.as_bytes()).expect("en-tête valide")
}

fn valeur_entete(req: &Request, nom: &str) -> Option<String> {
    req.headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(nom))
        .map(|h| h.value.as_str().to_string())
}

fn depuis_extension(origine: &Option<String>) -> bool {
    matches!(origine, Some(o) if o.starts_with("chrome-extension://") || o.starts_with("moz-extension://"))
}

fn json_rep(code: u16, v: Value, origine: &Option<String>) -> Reponse {
    let mut r = Response::from_string(v.to_string())
        .with_status_code(code)
        .with_header(entete("Content-Type", "application/json; charset=utf-8"));
    if depuis_extension(origine) {
        let o = origine.as_deref().unwrap();
        r.add_header(entete("Access-Control-Allow-Origin", o));
        r.add_header(entete("Access-Control-Allow-Headers", "Content-Type, X-Atelier-Meta"));
        r.add_header(entete("Access-Control-Allow-Methods", "GET, POST, OPTIONS"));
    }
    r
}

fn traiter(app: &AppHandle, req: &mut Request) -> Reponse {
    let origine = valeur_entete(req, "Origin");
    // Une page web envoie toujours son Origin : si ce n'est pas une extension, on refuse.
    if origine.is_some() && !depuis_extension(&origine) {
        return json_rep(403, json!({"erreur": "origine refusée"}), &None);
    }
    let chemin = req.url().split('?').next().unwrap_or("").to_string();
    match (req.method(), chemin.as_str()) {
        (Method::Options, _) => json_rep(204, json!({}), &origine),
        (Method::Get, "/etat") => json_rep(
            200,
            json!({"app": "atelier", "version": env!("CARGO_PKG_VERSION")}),
            &origine,
        ),
        (Method::Get, "/veille/lexique") => json_rep(200, veille::lexique(app), &origine),
        (Method::Post, "/veille/candidats") | (Method::Post, "/veille/explore-fini") | (Method::Get, "/veille/a-explorer") => {
            if !depuis_extension(&origine) {
                return json_rep(403, json!({"erreur": "réservé à l'extension"}), &None);
            }
            match veille_route(app, req, &chemin) {
                Ok(v) => json_rep(200, v, &origine),
                Err(e) => json_rep(400, json!({"erreur": e}), &origine),
            }
        }
        (Method::Post, "/extraits") => {
            if !depuis_extension(&origine) {
                return json_rep(403, json!({"erreur": "envoi réservé à l'extension"}), &None);
            }
            match recevoir(app, req) {
                Ok(id) => json_rep(201, json!({"id": id}), &origine),
                Err(e) => json_rep(400, json!({"erreur": e}), &origine),
            }
        }
        _ => json_rep(404, json!({"erreur": "introuvable"}), &origine),
    }
}

fn lire_json(req: &mut Request) -> Result<Value, String> {
    let mut corps = Vec::new();
    req.as_reader().take(4 * 1024 * 1024).read_to_end(&mut corps).map_err(|e| e.to_string())?;
    serde_json::from_slice(&corps).map_err(|_| "JSON illisible".to_string())
}

fn veille_route(app: &AppHandle, req: &mut Request, chemin: &str) -> Result<Value, String> {
    match chemin {
        "/veille/candidats" => Ok(json!({"nouveaux": veille::ajouter_candidats(app, &lire_json(req)?)?})),
        "/veille/explore-fini" => {
            let v = lire_json(req)?;
            veille::compte_explore(app, v["plateforme"].as_str().unwrap_or(""), v["compte"].as_str().unwrap_or(""), v["trouvees"].as_u64().unwrap_or(0))?;
            Ok(json!({"ok": true}))
        }
        _ => {
            let quota = req.url().split("quota=").nth(1).and_then(|q| q.split('&').next()?.parse().ok()).unwrap_or(30u64).min(500);
            Ok(veille::prochain_compte(app, quota)?.map(|c| json!({"compte": c})).unwrap_or(json!({})))
        }
    }
}

fn extension_pour(type_mime: &str) -> &'static str {
    let t = type_mime.to_ascii_lowercase();
    if t.contains("ogg") {
        "ogg"
    } else if t.contains("mp4") || t.contains("m4a") || t.contains("aac") {
        "m4a"
    } else if t.contains("wav") {
        "wav"
    } else if t.contains("mpeg") || t.contains("mp3") {
        "mp3"
    } else {
        "webm"
    }
}

fn recevoir(app: &AppHandle, req: &mut Request) -> Result<String, String> {
    let type_mime = valeur_entete(req, "Content-Type").unwrap_or_else(|| "audio/webm".into());
    let meta_b64 = valeur_entete(req, "X-Atelier-Meta").ok_or("en-tête X-Atelier-Meta manquant")?;
    let octets_meta = base64::engine::general_purpose::STANDARD
        .decode(meta_b64.trim())
        .map_err(|_| "métadonnées illisibles")?;
    let recues: Value = serde_json::from_slice(&octets_meta).map_err(|_| "métadonnées illisibles")?;

    if req.body_length().map(|n| n as u64 > TAILLE_MAX).unwrap_or(false) {
        return Err("extrait trop gros".into());
    }
    let mut audio = Vec::new();
    req.as_reader()
        .take(TAILLE_MAX + 1)
        .read_to_end(&mut audio)
        .map_err(|e| e.to_string())?;
    if audio.is_empty() || audio.len() as u64 > TAILLE_MAX {
        return Err("extrait vide ou trop gros".into());
    }

    let id = stockage::nouvel_id();
    let dossier = stockage::dossier_extraits(app).join(&id);
    std::fs::create_dir_all(&dossier).map_err(|e| e.to_string())?;
    let fichier = format!("original.{}", extension_pour(&type_mime));
    std::fs::write(dossier.join(&fichier), &audio).map_err(|e| e.to_string())?;
    let meta = meta_nouvel_extrait(&id, &fichier, &type_mime, &recues);
    stockage::ecrire_meta(&dossier, &meta)?;
    let _ = app.emit("extrait-recu", &meta);
    Ok(id)
}

/// La fiche d'un nouvel extrait. On ne garde des métadonnées reçues que les champs attendus.
pub fn meta_nouvel_extrait(id: &str, fichier: &str, type_mime: &str, recues: &Value) -> Value {
    json!({
        "id": id,
        "recu_le": chrono::Local::now().to_rfc3339(),
        "fichier": fichier,
        "type_mime": type_mime,
        "langue": recues.get("langue").and_then(Value::as_str).unwrap_or("gun"),
        "source": recues.get("source").cloned().unwrap_or(Value::Null),
        "position_debut": recues.get("position_debut").cloned().unwrap_or(Value::Null),
        "position_fin": recues.get("position_fin").cloned().unwrap_or(Value::Null),
        "duree_capture": recues.get("duree_capture").cloned().unwrap_or(Value::Null),
        "capture_le": recues.get("capture_le").cloned().unwrap_or(Value::Null),
        "outil": recues.get("outil").cloned().unwrap_or(Value::Null),
        "statut": "brouillon",
        "type": "phrase",
        "edition": {"version": 2, "debruitage": 40, "normaliser": true},
        "goun": "",
        "fr": "",
        "fr_literal": "",
        "note": "",
        "segmentation": []
    })
}
