//! Veille linguistique : les vidéos repérées par l'extension (TikTok, YouTube, Facebook) qui semblent
//! parler gun, et les comptes qui les publient.
//!
//! Tout est gardé sur le PC, dans `veille.json` (à côté des extraits) :
//!   candidats : url → { plateforme, compte, profil, texte, mots, score, statut, vu_le, … }
//!               statut : "nouveau" | "accepte" | "rejete"
//!   comptes   : "plateforme:compte" → { profil, statut, accord, nb_videos, score_max, … }
//!               statut : "repere" | "a_explorer" | "en_cours" | "explore" | "ignore"
//!               accord : "inconnu" | "oui" | "non"  (accord du créateur pour publier sa voix)
//!   explorations : "AAAA-MM-JJ" → nombre de profils explorés ce jour-là
//!
//! Aucun son n'est téléchargé par la veille : seulement des métadonnées. Le son d'une vidéo n'est
//! récupéré que quand un éditeur l'accepte.

use serde_json::{json, Map, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

use crate::stockage;

/// Une vidéo dont le score atteint ce seuil fait explorer son compte.
pub const SEUIL_COMPTE: f64 = 4.0;
static VERROU: Mutex<()> = Mutex::new(());

fn dossier(app: &AppHandle) -> PathBuf {
    stockage::dossier_extraits(app).parent().map(|p| p.to_path_buf()).unwrap_or_default()
}

fn fichier(app: &AppHandle) -> PathBuf {
    dossier(app).join("veille.json")
}

pub fn lire(app: &AppHandle) -> Value {
    let v: Value = fs::read_to_string(fichier(app)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({}));
    normaliser(v)
}

fn normaliser(mut v: Value) -> Value {
    for cle in ["candidats", "comptes", "explorations"] {
        if !v[cle].is_object() {
            v[cle] = json!({});
        }
    }
    v
}

fn ecrire(app: &AppHandle, v: &Value) -> Result<(), String> {
    let f = fichier(app);
    let tmp = f.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(tmp, f).map_err(|e| e.to_string())
}

/// Lecture-modification-écriture sous verrou (le serveur local et l'interface écrivent tous les deux).
pub fn modifier<T>(app: &AppHandle, f: impl FnOnce(&mut Value) -> Result<T, String>) -> Result<T, String> {
    let _g = VERROU.lock().map_err(|_| "veille verrouillée")?;
    let mut v = lire(app);
    let r = f(&mut v)?;
    ecrire(app, &v)?;
    Ok(r)
}

fn maintenant() -> String {
    chrono::Local::now().to_rfc3339()
}

fn aujourdhui() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn texte(v: &Value, cle: &str, max: usize) -> String {
    v[cle].as_str().unwrap_or("").trim().chars().take(max).collect()
}

fn cle_compte(plateforme: &str, compte: &str) -> String {
    format!("{plateforme}:{}", compte.trim_start_matches('@').to_lowercase())
}

/// Ajoute / met à jour les vidéos envoyées par l'extension. Renvoie le nombre de nouvelles.
pub fn ajouter_candidats(app: &AppHandle, recus: &Value) -> Result<usize, String> {
    let liste = recus["candidats"].as_array().cloned().unwrap_or_default();
    let n = modifier(app, |v| Ok(fusionner(v, &liste, &maintenant())))?;
    let _ = app.emit("veille-maj", n);
    Ok(n)
}

/// Logique pure de fusion (testée sans AppHandle).
pub fn fusionner(v: &mut Value, liste: &[Value], quand: &str) -> usize {
    let mut nouveaux = 0;
    for c in liste.iter().take(500) {
        let url = texte(c, "url", 500);
        if !url.starts_with("https://") {
            continue;
        }
        let plateforme = texte(c, "plateforme", 30);
        let compte = texte(c, "compte", 100).trim_start_matches('@').to_lowercase();
        let score = c["score"].as_f64().unwrap_or(0.0).clamp(0.0, 1000.0);
        let mots: Vec<Value> = c["mots"].as_array().cloned().unwrap_or_default().into_iter().take(40).collect();
        let existant = v["candidats"].get(&url).cloned();
        let mut e = match existant {
            Some(e) => e,
            None => {
                nouveaux += 1;
                json!({"statut": "nouveau", "vu_le": quand})
            }
        };
        e["url"] = json!(url);
        e["plateforme"] = json!(plateforme);
        if !compte.is_empty() {
            e["compte"] = json!(compte);
        }
        for (cle, max) in [("texte", 600), ("titre", 200), ("profil", 300), ("video_id", 60)] {
            let t = texte(c, cle, max);
            if !t.is_empty() {
                e[cle] = json!(t);
            }
        }
        if score >= e["score"].as_f64().unwrap_or(0.0) {
            e["score"] = json!(score);
            e["mots"] = Value::Array(mots);
        }
        e["revu_le"] = json!(quand);
        v["candidats"][&url] = e;

        if !compte.is_empty() {
            let k = cle_compte(&plateforme, &compte);
            let mut ct = v["comptes"].get(&k).cloned().unwrap_or_else(|| {
                json!({"plateforme": plateforme, "compte": compte, "statut": "repere", "accord": "inconnu", "vu_le": quand})
            });
            let profil = texte(c, "profil", 300);
            if !profil.is_empty() {
                ct["profil"] = json!(profil);
            }
            let urls: Vec<&String> = v["candidats"]
                .as_object()
                .map(|o| o.iter().filter(|(_, x)| x["compte"] == json!(compte) && x["plateforme"] == json!(plateforme)).map(|(u, _)| u).collect())
                .unwrap_or_default();
            ct["nb_videos"] = json!(urls.len());
            let smax = ct["score_max"].as_f64().unwrap_or(0.0).max(score);
            ct["score_max"] = json!(smax);
            if ct["statut"] == "repere" && smax >= SEUIL_COMPTE {
                ct["statut"] = json!("a_explorer");
            }
            v["comptes"][&k] = ct;
        }
    }
    nouveaux
}

/// Le prochain compte à explorer (le plus prometteur d'abord), dans la limite du quota du jour.
pub fn prochain_compte(app: &AppHandle, quota: u64) -> Result<Option<Value>, String> {
    modifier(app, |v| {
        let jour = aujourdhui();
        let faits = v["explorations"][&jour].as_u64().unwrap_or(0);
        if faits >= quota {
            return Ok(None);
        }
        // un compte resté « en cours » plus d'une heure (extension fermée…) redevient à explorer
        let limite = (chrono::Local::now() - chrono::Duration::hours(1)).to_rfc3339();
        let mut meilleur: Option<(String, f64)> = None;
        if let Some(o) = v["comptes"].as_object_mut() {
            for (k, c) in o.iter_mut() {
                if c["statut"] == "en_cours" && c["explore_le"].as_str().unwrap_or("") < limite.as_str() {
                    c["statut"] = json!("a_explorer");
                }
                if c["statut"] == "a_explorer" && c["profil"].as_str().map(|p| p.starts_with("https://")).unwrap_or(false) {
                    let s = c["score_max"].as_f64().unwrap_or(0.0);
                    if meilleur.as_ref().map(|(_, m)| s > *m).unwrap_or(true) {
                        meilleur = Some((k.clone(), s));
                    }
                }
            }
        }
        let Some((k, _)) = meilleur else { return Ok(None) };
        v["comptes"][&k]["statut"] = json!("en_cours");
        v["comptes"][&k]["explore_le"] = json!(maintenant());
        v["explorations"][&jour] = json!(faits + 1);
        Ok(Some(v["comptes"][&k].clone()))
    })
}

pub fn compte_explore(app: &AppHandle, plateforme: &str, compte: &str, trouvees: u64) -> Result<(), String> {
    modifier(app, |v| {
        let k = cle_compte(plateforme, compte);
        if v["comptes"].get(&k).is_some() {
            v["comptes"][&k]["statut"] = json!("explore");
            v["comptes"][&k]["explore_le"] = json!(maintenant());
            v["comptes"][&k]["trouvees_derniere_fois"] = json!(trouvees);
        }
        Ok(())
    })?;
    let _ = app.emit("veille-maj", 0);
    Ok(())
}

// ------------------------------------------------------------------ lexique (pour le score gun)

fn fichier_lexique(app: &AppHandle) -> PathBuf {
    dossier(app).join("lexique-veille.json")
}

pub fn lexique(app: &AppHandle) -> Value {
    fs::read_to_string(fichier_lexique(app)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({"mots": []}))
}

// ------------------------------------------------------------------ commandes de l'interface

#[tauri::command]
pub fn veille_etat(app: AppHandle) -> Value {
    let mut v = lire(&app);
    v["aujourdhui"] = json!(v["explorations"][aujourdhui()].as_u64().unwrap_or(0));
    v
}

/// accepte / rejete / nouveau (remettre en attente)
#[tauri::command]
pub fn veille_decider(app: AppHandle, url: String, decision: String) -> Result<(), String> {
    if !["accepte", "rejete", "nouveau"].contains(&decision.as_str()) {
        return Err("décision inconnue".into());
    }
    modifier(&app, |v| {
        let c = v["candidats"].get_mut(&url).ok_or("vidéo inconnue")?;
        c["statut"] = json!(decision);
        c["decide_le"] = json!(maintenant());
        // une vidéo acceptée : son compte mérite d'être exploré
        if decision == "accepte" {
            let (p, ct) = (c["plateforme"].as_str().unwrap_or("").to_string(), c["compte"].as_str().unwrap_or("").to_string());
            let k = cle_compte(&p, &ct);
            if let Some(compte) = v["comptes"].get_mut(&k) {
                if compte["statut"] == "repere" {
                    compte["statut"] = json!("a_explorer");
                }
            }
        }
        Ok(())
    })
}

/// Change le statut d'exploration ou l'accord d'un compte.
#[tauri::command]
pub fn veille_compte(app: AppHandle, cle: String, champ: String, valeur: String) -> Result<(), String> {
    let permis = match champ.as_str() {
        "statut" => ["repere", "a_explorer", "explore", "ignore"].contains(&valeur.as_str()),
        "accord" => ["inconnu", "oui", "non"].contains(&valeur.as_str()),
        _ => false,
    };
    if !permis {
        return Err("réglage de compte inconnu".into());
    }
    modifier(&app, |v| {
        let c = v["comptes"].get_mut(&cle).ok_or("compte inconnu")?;
        c[&champ] = json!(valeur);
        Ok(())
    })
}

/// L'interface transmet les formes du dictionnaire utiles au score (sans tons, 3 lettres et plus).
#[tauri::command]
pub fn veille_definir_lexique(app: AppHandle, mots: Vec<String>) -> Result<usize, String> {
    let mut m: Vec<String> = mots.into_iter().map(|x| x.trim().to_lowercase()).filter(|x| x.chars().count() >= 3 && x.len() < 40).collect();
    m.sort();
    m.dedup();
    let n = m.len();
    let mut o = Map::new();
    o.insert("mots".into(), json!(m));
    o.insert("maj".into(), json!(maintenant()));
    fs::write(fichier_lexique(&app), Value::Object(o).to_string()).map_err(|e| e.to_string())?;
    Ok(n)
}

// ------------------------------------------------------------------ récupérer le son d'une vidéo acceptée

pub fn etat_ytdlp() -> Value {
    match crate::outils::commande("yt-dlp").arg("--version").output() {
        Ok(o) if o.status.success() => json!({"present": true, "version": String::from_utf8_lossy(&o.stdout).trim()}),
        _ => json!({"present": false}),
    }
}

#[tauri::command]
pub fn veille_ytdlp() -> Value {
    etat_ytdlp()
}

/// Télécharge le son d'une vidéo acceptée avec yt-dlp et en fait un extrait de l'Atelier.
#[tauri::command]
pub async fn veille_recuperer(app: AppHandle, url: String) -> Result<Value, String> {
    let c = lire(&app)["candidats"].get(&url).cloned().ok_or("vidéo inconnue")?;
    if !url.starts_with("https://") {
        return Err("adresse refusée".into());
    }
    let id = stockage::nouvel_id();
    let dos = stockage::dossier_extraits(&app).join(&id);
    fs::create_dir_all(&dos).map_err(|e| e.to_string())?;
    let sortie = crate::outils::commande("yt-dlp")
        .args(["-f", "bestaudio/best", "--no-playlist", "--max-filesize", "150M", "--no-progress", "-o"])
        .arg(dos.join("original.%(ext)s"))
        .arg("--")
        .arg(&url)
        .output();
    let echec = |msg: String| {
        let _ = fs::remove_dir_all(&dos);
        Err(msg)
    };
    match sortie {
        Err(e) => return echec(format!("yt-dlp introuvable ({e}) : installe-le, ou capture le passage depuis le navigateur")),
        Ok(o) if !o.status.success() => {
            let err = String::from_utf8_lossy(&o.stderr);
            return echec(format!("yt-dlp : {}", err.trim().lines().last().unwrap_or("échec")));
        }
        _ => {}
    }
    let fichier = fs::read_dir(&dos)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|f| f.file_name().to_string_lossy().to_string())
        .find(|n| n.starts_with("original.") && !n.ends_with(".part"))
        .ok_or("yt-dlp n'a rien téléchargé")?;
    let ext = fichier.rsplit('.').next().unwrap_or("webm").to_string();
    let type_mime = match ext.as_str() {
        "m4a" | "mp4" => "audio/mp4",
        "mp3" => "audio/mpeg",
        "ogg" | "opus" => "audio/ogg",
        _ => "audio/webm",
    };
    let recues = json!({
        "langue": "gun",
        "source": {"url": url, "titre": c["titre"].as_str().or(c["texte"].as_str()).unwrap_or(""),
                   "plateforme": c["plateforme"], "compte": c["compte"], "video_id": c["video_id"]},
        "capture_le": maintenant(),
        "outil": "atelier-veille (yt-dlp)",
    });
    let mut meta = crate::serveur::meta_nouvel_extrait(&id, &fichier, type_mime, &recues);
    meta["veille"] = json!({"url": url, "score": c["score"], "mots": c["mots"]});
    if let Some(t) = c["titre"].as_str().or(c["texte"].as_str()) {
        meta["titre"] = json!(t.chars().take(80).collect::<String>());
    }
    stockage::ecrire_meta(&dos, &meta)?;
    modifier(&app, |v| {
        if let Some(x) = v["candidats"].get_mut(&url) {
            x["statut"] = json!("accepte");
            x["extrait"] = json!(id);
        }
        Ok(())
    })?;
    let _ = app.emit("extrait-recu", &meta);
    Ok(meta)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fusion_et_comptes() {
        let mut v = normaliser(json!({}));
        let liste = vec![
            json!({"url": "https://www.tiktok.com/@ami/video/1", "plateforme": "tiktok", "compte": "ami",
                   "profil": "https://www.tiktok.com/@ami", "texte": "Akuɛ #gungbe", "score": 2.5, "mots": ["akue"]}),
            json!({"url": "https://www.tiktok.com/@ami/video/2", "plateforme": "tiktok", "compte": "@Ami", "score": 5.0}),
            json!({"url": "javascript:alert(1)", "plateforme": "x", "score": 9.0}),
        ];
        assert_eq!(fusionner(&mut v, &liste, "2027-01-01T10:00:00+01:00"), 2);
        let c = &v["comptes"]["tiktok:ami"];
        assert_eq!(c["nb_videos"], 2);
        assert_eq!(c["statut"], "a_explorer"); // score 5 ≥ seuil
        assert_eq!(v["candidats"]["https://www.tiktok.com/@ami/video/1"]["statut"], "nouveau");
        // revue : pas de doublon, le meilleur score est gardé
        let liste2 = vec![json!({"url": "https://www.tiktok.com/@ami/video/1", "plateforme": "tiktok", "compte": "ami", "score": 1.0})];
        assert_eq!(fusionner(&mut v, &liste2, "2027-01-01T11:00:00+01:00"), 0);
        assert_eq!(v["candidats"]["https://www.tiktok.com/@ami/video/1"]["score"], 2.5);
    }
}
