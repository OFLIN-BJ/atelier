//! Atelier — environnement d'édition linguistique de Gunble.

mod depot;
mod export;
mod outils;
mod rendu;
mod serveur;
mod stockage;
mod veille;

use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tauri::AppHandle;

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
    for protege in ["id", "fichier", "type_mime", "recu_le", "source", "export", "publication", "duplique_de", "partie_de"] {
        nouveau[protege] = ancien[protege].clone();
    }
    if ancien["statut"] == "publie" || ancien["statut"] == "exporte" {
        // une fiche modifiée après export doit être réexportée
        nouveau["statut"] = json!("modifie");
    }
    stockage::ecrire_meta(&dossier, &nouveau)?;
    Ok(nouveau)
}

/// Nouvel extrait qui partage le même son d'origine (copié dans son propre dossier),
/// sans transcription, sans export : point de départ commun de « Dupliquer » et « Nouvelle entrée ».
fn copie_vierge(app: &AppHandle, id: &str) -> Result<(PathBuf, Value), String> {
    let dossier = stockage::dossier_extrait(app, id)?;
    let meta = stockage::lire_meta(&dossier)?;
    let nouvel = stockage::nouvel_id();
    let cible = stockage::dossier_extraits(app).join(&nouvel);
    fs::create_dir_all(&cible).map_err(|e| e.to_string())?;
    let fichier = meta["fichier"].as_str().unwrap_or("original.webm").to_string();
    fs::copy(dossier.join(&fichier), cible.join(&fichier)).map_err(|e| e.to_string())?;
    // les prises au micro suivent : les clips de la copie peuvent s'en servir
    if let Ok(liste) = fs::read_dir(&dossier) {
        for f in liste.flatten() {
            let n = f.file_name().to_string_lossy().to_string();
            if n.starts_with("prise-") {
                fs::copy(f.path(), cible.join(&n)).map_err(|e| e.to_string())?;
            }
        }
    }

    let mut copie = meta.clone();
    if let Some(o) = copie.as_object_mut() {
        for retire in ["export", "publication", "partie_de"] {
            o.remove(retire);
        }
    }
    copie["id"] = json!(nouvel);
    copie["recu_le"] = json!(chrono::Local::now().to_rfc3339());
    copie["statut"] = json!("brouillon");
    for vide in ["goun", "fr", "fr_literal", "note"] {
        copie[vide] = json!("");
    }
    copie["segmentation"] = json!([]);
    Ok((cible, copie))
}

/// Copie un extrait (même son d'origine) pour en transcrire une autre partie.
/// La copie repart de l'enregistrement complet, sans transcription ni export.
#[tauri::command]
fn dupliquer_extrait(app: AppHandle, id: String) -> Result<Value, String> {
    let (cible, mut copie) = copie_vierge(&app, &id)?;
    copie["duplique_de"] = json!(id);
    copie["edition"]["debut"] = json!(0.0);
    copie["edition"]["fin"] = Value::Null;
    copie["edition"]["silences"] = json!([]);
    copie["edition"]["pistes"] = Value::Null; // la copie repart de l'enregistrement complet
    copie["edition"]["clips"] = Value::Null;
    copie["edition"]["marqueurs"] = json!([]);
    stockage::ecrire_meta(&cible, &copie)?;
    Ok(copie)
}

/// Nouvelle entrée faite d'une portion de la piste : l'interface envoie le montage de cette portion
/// (clips ramenés au début) et ses bornes dans l'enregistrement d'origine (`de`, `a`, en secondes).
/// Le son d'origine reste entier : on peut toujours élargir la portion ou écouter l'original (W).
#[tauri::command]
fn nouvelle_entree(app: AppHandle, id: String, edition: Value, titre: String, de: f64, a: f64) -> Result<Value, String> {
    let (cible, mut copie) = copie_vierge(&app, &id)?;
    if let Some(o) = copie.as_object_mut() {
        o.remove("duplique_de");
    }
    copie["partie_de"] = json!({"id": id, "de": de, "a": a});
    copie["titre"] = json!(titre);
    copie["edition"] = edition;
    // le passage dans la vidéo source, pour le lien #t=… du YAML
    if let Some(p) = copie["position_debut"].as_f64() {
        let arrondi = |x: f64| (x * 10.0).round() / 10.0;
        copie["position_debut"] = json!(arrondi(p + de));
        copie["position_fin"] = json!(arrondi(p + a));
    }
    stockage::ecrire_meta(&cible, &copie)?;
    Ok(copie)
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

/// État de la copie de gunble gérée par l'Atelier (jamais ton propre clone).
#[tauri::command]
fn etat_depot(app: AppHandle) -> Value {
    let copie = depot::dossier_copie(&app);
    let git = depot::git_present();
    let commit = if copie.join(".git").is_dir() {
        outils::git(&copie, &["log", "-1", "--format=%h · %cd", "--date=format:%d/%m %H:%M"]).ok()
    } else {
        None
    };
    json!({"git": git, "pret": commit.is_some(), "commit": commit})
}

/// Récupère le dernier main de gunble dans la copie de l'Atelier (clone la première fois).
#[tauri::command]
async fn synchroniser(app: AppHandle) -> Result<String, String> {
    let r = stockage::lire_reglages(&app);
    depot::synchroniser(&app, &r.depot_url)
}

/// Le dictionnaire de la copie locale (à jour après synchronisation, disponible hors ligne).
#[tauri::command]
fn dictionnaire_local(app: AppHandle) -> Option<String> {
    fs::read_to_string(depot::dossier_copie(&app).join("dist").join("v1").join("dictionnaire.json")).ok()
}

/// Une entrée du dictionnaire à écrire : le mot proposé, son identifiant, son chemin dans le dépôt.
struct Entree {
    mot: export::MotPropose,
    id: String,
    yaml: String,
}

/// Donne un identifiant à chaque mot proposé, sans jamais reprendre un identifiant déjà pris :
/// ni dans gunble (dernier main), ni dans les exports en attente, ni par un autre extrait.
/// Un mot déjà exporté par cette fiche garde son identifiant.
fn plan_entrees(app: &AppHandle, meta: &Value) -> Result<Vec<Entree>, String> {
    use std::collections::HashSet;
    let langue = meta["langue"].as_str().unwrap_or("gun").to_string();
    let mots = export::mots_proposes(meta)?;
    if mots.is_empty() {
        return Ok(Vec::new());
    }
    let dossier = export::dossier_entrees(&langue);
    let prefixe = export::prefixe_entree(&langue);
    let tige = |n: &str| n.trim_end_matches(".yaml").trim_end_matches(".yml").to_string();
    let mien: Vec<(String, String)> = meta["export"]["entrees"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|e| Some((e["forme"].as_str()?.to_string(), e["id"].as_str()?.to_string())))
        .chain(
            // fiche de type « mot » : son entrée est l'export principal
            meta["export"]["id_phrase"].as_str().filter(|i| i.starts_with(&format!("{prefixe}-"))).map(|i| (texte_meta(meta, "goun"), i.to_string())),
        )
        .collect();
    let mes_ids: HashSet<String> = mien.iter().map(|(_, i)| i.clone()).collect();
    let mut pris: HashSet<String> = depot::noms_distants(app, &dossier).iter().map(|n| tige(n)).collect();
    if let Ok(l) = fs::read_dir(depot::dossier_export(app).join(&dossier)) {
        pris.extend(l.flatten().map(|f| tige(&f.file_name().to_string_lossy())).filter(|i| !mes_ids.contains(i)));
    }
    if let Ok(l) = fs::read_dir(stockage::dossier_extraits(app)) {
        for d in l.flatten() {
            if let Ok(m) = stockage::lire_meta(&d.path()) {
                if m["id"] == meta["id"] {
                    continue;
                }
                for e in m["export"]["entrees"].as_array().cloned().unwrap_or_default() {
                    if let Some(i) = e["id"].as_str() {
                        pris.insert(i.to_string());
                    }
                }
                if let Some(i) = m["export"]["id_phrase"].as_str() {
                    pris.insert(i.to_string());
                }
            }
        }
    }
    let mut res = Vec::new();
    for mot in mots {
        let base = Some(export::ascii_mot(&mot.forme)).filter(|b| !b.is_empty()).unwrap_or_else(|| "mot".into());
        let debut = format!("{prefixe}-{base}-");
        let deja = mien.iter().find(|(f, i)| f.trim() == mot.forme.trim() && i.starts_with(&debut)).map(|(_, i)| i.clone());
        let id = match deja.filter(|i| !pris.contains(i)) {
            Some(i) => i,
            None => (1..1000).map(|n| format!("{debut}{n:03}")).find(|i| !pris.contains(i)).ok_or("plus d'identifiant libre")?,
        };
        pris.insert(id.clone());
        res.push(Entree { yaml: format!("{dossier}/{id}.yaml"), id, mot });
    }
    Ok(res)
}

fn texte_meta(meta: &Value, champ: &str) -> String {
    meta[champ].as_str().unwrap_or("").trim().to_string()
}

/// Son d'un mot (fiche de type « mot ») : chemin dans le dépôt, et chemin vu depuis audio/ pour l'entrée.
fn audio_entree(langue: &str, id: &str, ext: &str) -> (String, String) {
    let depuis_audio = if langue == "gun" { format!("entries/{id}.{ext}") } else { format!("{langue}/entries/{id}.{ext}") };
    (format!("audio/{depuis_audio}"), depuis_audio)
}

/// Le YAML tel qu'il sera exporté, calculé à partir de la fiche en cours (aperçu en direct).
#[tauri::command]
fn apercu_yaml(app: AppHandle, meta: Value) -> Result<String, String> {
    let r = stockage::lire_reglages(&app);
    let langue = meta["langue"].as_str().unwrap_or("gun").to_string();
    let ext = if outils::etat_ffmpeg(&outils::chemin_ffmpeg(&r.ffmpeg))["opus"].as_bool().unwrap_or(false) { "ogg" } else { "wav" };
    if meta["type"] == "mot" {
        let mut e = plan_entrees(&app, &meta)?.into_iter().next().ok_or("écris le mot et son sens")?;
        e.mot.audio = Some(audio_entree(&langue, &e.id, ext).1);
        return Ok(format!("# {}\n{}", e.yaml, export::yaml_entree(&meta, &e.id, &langue, &e.mot, &r.contributeur)?));
    }
    let id_phrase = export::identifiant(&meta);
    let (rel_yaml, rel_audio) = export::chemins(&langue, &id_phrase, ext);
    let mut texte = format!("# {rel_yaml}\n{}", export::yaml(&meta, &id_phrase, &rel_audio, &r.contributeur)?);
    match plan_entrees(&app, &meta) {
        Ok(entrees) => {
            for e in entrees {
                let y = export::yaml_entree(&meta, &e.id, &langue, &e.mot, &r.contributeur)?;
                texte.push_str(&format!("\n# ─────────────── mot proposé : {} ───────────────\n{y}", e.yaml));
            }
        }
        Err(e) => texte.push_str(&format!("\n# ⚠ Mots proposés : {e}\n")),
    }
    Ok(texte)
}

/// Ouvre l'explorateur sur le fichier exporté (ou sur le dossier d'export).
#[tauri::command]
fn ouvrir_export(app: AppHandle, chemin: Option<String>) -> Result<(), String> {
    let base = depot::dossier_export(&app);
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let cible = chemin
        .filter(|c| !c.contains(".."))
        .map(|c| base.join(c))
        .filter(|p| p.is_file());
    outils::montrer_dans_explorateur(&base, cible.as_deref())
}

/// Nom que portera le fichier exporté, pour l'afficher pendant qu'on écrit le titre.
#[tauri::command]
fn nom_export(app: AppHandle, meta: Value) -> String {
    if meta["type"] == "mot" {
        if let Ok(Some(e)) = plan_entrees(&app, &meta).map(|v| v.into_iter().next()) {
            return e.id;
        }
    }
    export::identifiant(&meta)
}

#[tauri::command]
fn ouvrir_lien(url: String) -> Result<(), String> {
    outils::ouvrir_lien(&url)
}

// ------------------------------------------------------------------ rendu audio

/// Une prise enregistrée au micro dans l'Atelier : prise-<date>-<6 caractères>.<webm|ogg|wav>
fn fichier_prise(dossier: &std::path::Path, nom: &str) -> Result<PathBuf, String> {
    let ext_ok = [".webm", ".ogg", ".wav"].iter().any(|e| nom.ends_with(e));
    let car_ok = nom.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.');
    if !nom.starts_with("prise-") || !ext_ok || !car_ok || nom.contains("..") {
        return Err("nom de prise invalide".into());
    }
    let f = dossier.join(nom);
    if !f.is_file() {
        return Err(format!("prise {nom} introuvable"));
    }
    Ok(f)
}

/// Garde une prise enregistrée au micro dans le dossier de l'extrait ; renvoie son nom.
#[tauri::command]
fn enregistrer_prise(app: AppHandle, id: String, octets: Vec<u8>, extension: String) -> Result<String, String> {
    let dossier = stockage::dossier_extrait(&app, &id)?;
    let ext = match extension.as_str() {
        "ogg" | "wav" => extension.as_str(),
        _ => "webm",
    };
    let nom = format!("prise-{}.{ext}", stockage::nouvel_id());
    fs::write(dossier.join(&nom), octets).map_err(|e| e.to_string())?;
    Ok(nom)
}

#[tauri::command]
fn audio_prise(app: AppHandle, id: String, nom: String) -> Result<tauri::ipc::Response, String> {
    let dossier = stockage::dossier_extrait(&app, &id)?;
    let f = fichier_prise(&dossier, &nom)?;
    Ok(tauri::ipc::Response::new(fs::read(f).map_err(|e| e.to_string())?))
}

/// Source que l'interface écoute et exporte : l'original (ou une prise au micro, `fichier`)
/// débruité, mis à la vitesse et à la hauteur voulues (WAV 48 kHz mono). Gardée en cache.
#[tauri::command]
async fn source_traitee(
    app: AppHandle,
    id: String,
    debruitage: f64,
    vitesse: f64,
    hauteur: Option<f64>,
    fichier: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    let r = stockage::lire_reglages(&app);
    let dossier = stockage::dossier_extrait(&app, &id)?;
    let (entree, prefixe) = match &fichier {
        Some(nom) => {
            let f = fichier_prise(&dossier, nom)?;
            let tige = nom.split('.').next().unwrap_or("prise").to_string();
            (f, format!("cache-{tige}-"))
        }
        None => (stockage::fichier_original(&dossier, &stockage::lire_meta(&dossier)?), "cache-o-".to_string()),
    };
    let (d, v, h) = rendu::parametres(debruitage, vitesse, hauteur.unwrap_or(0.0));
    let vv = (v * 100.0).round() as u32;
    let nom = format!("{prefixe}{d}-{vv:03}-{}.wav", (h * 2.0).round() as i32);
    let garder = [nom.clone(), format!("{prefixe}0-{vv:03}-0.wav")];
    // pour cette source, on ne garde que la version demandée et sa version sans effets (Maj+W)
    if let Ok(liste) = fs::read_dir(&dossier) {
        for f in liste.flatten() {
            let n = f.file_name().to_string_lossy().to_string();
            let ancien_format = n.starts_with("cache-") && n[6..].starts_with(|c: char| c.is_ascii_digit());
            if (n.starts_with(&prefixe) || ancien_format) && !garder.contains(&n) {
                let _ = fs::remove_file(f.path());
            }
        }
    }
    let cible = dossier.join(&nom);
    if !cible.is_file() {
        let tmp = dossier.join(format!("{nom}.tmp.wav"));
        rendu::traiter_source(&outils::chemin_ffmpeg(&r.ffmpeg), &entree, &tmp, d, v, h)?;
        fs::rename(&tmp, &cible).map_err(|e| e.to_string())?;
    }
    Ok(tauri::ipc::Response::new(fs::read(&cible).map_err(|e| e.to_string())?))
}

/// Ouvre dans le lecteur par défaut de Windows le son rendu par l'interface (exactement ce qu'on entend).
#[tauri::command]
async fn ouvrir_dans_lecteur(meta: Value, audio_wav: Vec<u8>) -> Result<(), String> {
    let sortie = std::env::temp_dir().join(format!("Atelier - {}.wav", export::identifiant(&meta)));
    fs::write(&sortie, audio_wav).map_err(|e| e.to_string())?;
    outils::ouvrir_fichier(&sortie)
}

/// Ouvre le son exporté (en attente de publication) dans le lecteur par défaut.
#[tauri::command]
fn ouvrir_son_exporte(app: AppHandle, id: String) -> Result<(), String> {
    let dossier = stockage::dossier_extrait(&app, &id)?;
    let meta = stockage::lire_meta(&dossier)?;
    let rel = meta["export"]["audio"].as_str().ok_or("Cet extrait n'a pas encore été exporté.")?;
    let f = depot::dossier_export(&app).join(rel);
    if !f.is_file() {
        return Err("Le son a déjà été publié (il n'est plus dans les exports) : utilise « Ouvrir dans le lecteur ».".into());
    }
    outils::ouvrir_fichier(&f)
}

// ------------------------------------------------------------------ export, publication

/// Écrit le YAML et le son dans la zone d'attente de l'Atelier (<données>/export),
/// avec les mêmes chemins que dans le dépôt gunble.
/// `audio_wav` : le son rendu par l'interface, avec le même moteur que l'écoute.
#[tauri::command]
async fn exporter_extrait(app: AppHandle, id: String, audio_wav: Vec<u8>) -> Result<Value, String> {
    let depot = depot::dossier_export(&app);
    let r = stockage::lire_reglages(&app);
    let dossier = stockage::dossier_extrait(&app, &id)?;
    let mut meta = stockage::lire_meta(&dossier)?;
    let langue = meta["langue"].as_str().unwrap_or("gun").to_string();
    if !langue.chars().all(|c| c.is_ascii_lowercase()) {
        return Err("code de langue invalide".into());
    }
    let ffmpeg = outils::chemin_ffmpeg(&r.ffmpeg);
    let avec_ffmpeg = outils::etat_ffmpeg(&ffmpeg)["opus"].as_bool().unwrap_or(false);
    let ext = if avec_ffmpeg { "ogg" } else { "wav" };
    let mut entrees = plan_entrees(&app, &meta)?;

    // Type « mot » : l'extrait devient une entrée du dictionnaire (avec son son) ;
    // sinon c'est une phrase, et ses mots nouveaux deviennent des entrées proposées.
    let (id_phrase, rel_yaml, rel_audio, contenu) = if meta["type"] == "mot" {
        let mut e = entrees.remove(0);
        let (rel_audio, depuis_audio) = audio_entree(&langue, &e.id, ext);
        e.mot.audio = Some(depuis_audio);
        let y = export::yaml_entree(&meta, &e.id, &langue, &e.mot, &r.contributeur)?;
        (e.id, e.yaml, rel_audio, y)
    } else {
        let id_phrase = export::identifiant(&meta);
        let (rel_yaml, rel_audio) = export::chemins(&langue, &id_phrase, ext);
        let y = export::yaml(&meta, &id_phrase, &rel_audio, &r.contributeur)?;
        (id_phrase, rel_yaml, rel_audio, y)
    };
    let chemin_audio = depot.join(&rel_audio);
    let chemin_yaml = depot.join(&rel_yaml);
    for f in [&chemin_audio, &chemin_yaml] {
        if let Some(p) = f.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
    }

    // Le son n'est refait que si la découpe ou les filtres ont changé : une simple
    // correction du texte ne réencode rien (c'est ce qui rend la mise à jour auto légère).
    let meme_son = meta["export"]["edition"] == meta["edition"]
        && meta["export"]["audio"].as_str().map(|a| a.ends_with(ext)).unwrap_or(false);
    let ancien_son = meta["export"]["audio"].as_str().map(|a| depot.join(a));
    if meme_son && chemin_audio.is_file() {
        // déjà à jour
    } else if meme_son && ancien_son.as_ref().map(|a| a.is_file()).unwrap_or(false) {
        fs::rename(ancien_son.unwrap(), &chemin_audio).map_err(|e| e.to_string())?;
    } else if avec_ffmpeg {
        let tmp = std::env::temp_dir().join(format!("atelier-export-{id}.wav"));
        fs::write(&tmp, &audio_wav).map_err(|e| e.to_string())?;
        let res = rendu::encoder(&ffmpeg, &tmp, &chemin_audio, rendu::Format::Opus);
        let _ = fs::remove_file(&tmp);
        res?;
    } else {
        fs::write(&chemin_audio, &audio_wav).map_err(|e| e.to_string())?;
    }
    fs::write(&chemin_yaml, contenu).map_err(|e| e.to_string())?;

    // les mots proposés
    let mut liste_entrees = Vec::new();
    for e in &entrees {
        let f = depot.join(&e.yaml);
        if let Some(p) = f.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        fs::write(&f, export::yaml_entree(&meta, &e.id, &langue, &e.mot, &r.contributeur)?).map_err(|e| e.to_string())?;
        liste_entrees.push(json!({"forme": e.mot.forme, "id": e.id, "yaml": e.yaml, "sens": e.mot.sens_fr}));
    }
    // mots qui ne sont plus proposés (retirés, renommés) : retirés de l'attente
    for ancien in meta["export"]["entrees"].as_array().cloned().unwrap_or_default() {
        if let Some(y) = ancien["yaml"].as_str() {
            if !entrees.iter().any(|e| e.yaml == y) && y != rel_yaml {
                let _ = fs::remove_file(depot.join(y));
            }
        }
    }

    // Ancien export sous un autre nom (titre changé, .wav → .ogg…) : on le retire de l'attente.
    for (cle, nouveau) in [("audio", &rel_audio), ("yaml", &rel_yaml)] {
        if let Some(ancien) = meta["export"][cle].as_str() {
            if ancien != nouveau.as_str() {
                let _ = fs::remove_file(depot.join(ancien));
            }
        }
    }
    meta["statut"] = json!("exporte");
    meta["export"] = json!({
        "id_phrase": id_phrase,
        "yaml": rel_yaml,
        "audio": rel_audio,
        "edition": meta["edition"].clone(),
        "entrees": liste_entrees,
        "le": chrono::Local::now().to_rfc3339()
    });
    stockage::ecrire_meta(&dossier, &meta)?;
    Ok(meta)
}

/// Publie les extraits exportés : branche partie du dernier main de GitHub → commit → push,
/// puis ouvre la page de PR. La fusion se fait toujours à la main, sur GitHub, après relecture.
#[tauri::command]
async fn publier(app: AppHandle) -> Result<Value, String> {
    let r = stockage::lire_reglages(&app);
    let export = depot::dossier_export(&app);
    let extraits: Vec<(PathBuf, Value)> = fs::read_dir(stockage::dossier_extraits(&app))
        .map_err(|e| e.to_string())?
        .flatten()
        .filter_map(|e| stockage::lire_meta(&e.path()).ok().map(|m| (e.path(), m)))
        .filter(|(_, m)| m["statut"] == "exporte")
        .collect();
    let mut fichiers: Vec<String> = Vec::new();
    for (_, m) in &extraits {
        let mots = m["export"]["entrees"].as_array().cloned().unwrap_or_default();
        let proposes = mots.iter().filter_map(|e| e["yaml"].as_str().map(str::to_string));
        for f in ["yaml", "audio"].iter().filter_map(|c| m["export"][*c].as_str().map(str::to_string)).chain(proposes) {
            if export.join(&f).is_file() {
                fichiers.push(f);
            }
        }
    }
    if fichiers.is_empty() {
        return Err("Rien à publier : exporte d'abord des extraits.".into());
    }
    let message = format!("atelier : {} extrait(s) du {}", extraits.len(), chrono::Local::now().format("%Y-%m-%d"));
    let (branche, page) = depot::publier(&app, &r.depot_url, &fichiers, &message, &r.contributeur)?;
    if let Some(u) = &page {
        let _ = outils::ouvrir_lien(u);
    }
    for (dossier, mut m) in extraits {
        m["statut"] = json!("publie");
        m["publication"] = json!({"branche": branche, "le": chrono::Local::now().to_rfc3339()});
        let _ = stockage::ecrire_meta(&dossier, &m);
    }
    for f in &fichiers {
        let _ = fs::remove_file(export.join(f));
    }
    Ok(json!({"branche": branche, "url": page, "fichiers": fichiers.len()}))
}

// ------------------------------------------------------------------ fond d'écran

fn fichier_fond(app: &AppHandle) -> PathBuf {
    stockage::dossier_extraits(app).parent().map(|p| p.join("fond.jpg")).unwrap_or_default()
}

/// Le fond d'écran choisi (image déjà réduite par l'interface), s'il y en a un.
#[tauri::command]
fn lire_fond(app: AppHandle) -> tauri::ipc::Response {
    // vide = pas de fond d'écran
    tauri::ipc::Response::new(fs::read(fichier_fond(&app)).unwrap_or_default())
}

#[tauri::command]
fn ecrire_fond(app: AppHandle, octets: Vec<u8>) -> Result<(), String> {
    if octets.len() > 15 * 1024 * 1024 {
        return Err("image trop lourde".into());
    }
    fs::write(fichier_fond(&app), octets).map_err(|e| e.to_string())
}

#[tauri::command]
fn retirer_fond(app: AppHandle) -> Result<(), String> {
    let f = fichier_fond(&app);
    if f.is_file() {
        fs::remove_file(f).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ------------------------------------------------------------------ mises à jour

/// Cherche une nouvelle version sur GitHub (Releases, fichier latest.json signé).
#[tauri::command]
async fn verifier_maj(app: AppHandle) -> Result<Option<Value>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let maj = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    Ok(maj.map(|u| json!({"version": u.version, "actuelle": u.current_version, "notes": u.body})))
}

/// Télécharge, vérifie la signature, installe, puis relance l'Atelier.
#[tauri::command]
async fn installer_maj(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let maj = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Aucune mise à jour disponible.")?;
    maj.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart();
}

// ------------------------------------------------------------------ démarrage

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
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
            dupliquer_extrait,
            nouvelle_entree,
            lire_reglages,
            ecrire_reglages,
            etat_ffmpeg,
            etat_depot,
            synchroniser,
            dictionnaire_local,
            ouvrir_lien,
            verifier_maj,
            installer_maj,
            nom_export,
            apercu_yaml,
            ouvrir_export,
            source_traitee,
            veille::veille_etat,
            veille::veille_decider,
            veille::veille_compte,
            veille::veille_definir_lexique,
            veille::veille_ytdlp,
            veille::veille_recuperer,
            enregistrer_prise,
            audio_prise,
            ouvrir_dans_lecteur,
            lire_fond,
            ecrire_fond,
            retirer_fond,
            ouvrir_son_exporte,
            exporter_extrait,
            publier
        ])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de l'Atelier");
}
