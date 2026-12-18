//! Export d'un extrait au format du dépôt gunble (schema/phrase.schema.json).
//!
//! gun      → data/phrases/<id>.yaml                 + audio/phrases/<id>.ogg
//! autres   → data/langues/<code>/phrases/<id>.yaml  + audio/<code>/phrases/<id>.ogg

use serde_json::{json, Map, Value};

pub fn nettoyer(s: &str) -> String {
    let mut sortie = String::new();
    for c in s.to_lowercase().chars() {
        // signes posés sur la lettre d'avant (tons, nasale, point en dessous) : ignorés
        if ('\u{300}'..='\u{36f}').contains(&c) {
            continue;
        }
        let c = match c {
            'à' | 'â' | 'á' | 'ä' | 'ạ' => 'a',
            'é' | 'è' | 'ê' | 'ë' | 'ɛ' | 'ẹ' => 'e',
            'î' | 'ï' | 'í' | 'ì' | 'ị' => 'i',
            'ô' | 'ó' | 'ò' | 'ö' | 'ɔ' | 'ọ' => 'o',
            'û' | 'ù' | 'ú' | 'ü' | 'ụ' => 'u',
            'ɖ' | 'ḍ' => 'd',
            'ṣ' => 's',
            'ḥ' => 'h',
            'ṭ' => 't',
            'ŋ' | 'ṇ' => 'n',
            c => c,
        };
        if c.is_ascii_alphanumeric() {
            sortie.push(c);
        } else if !sortie.ends_with('-') {
            sortie.push('-');
        }
    }
    sortie.trim_matches('-').to_string()
}

/// Nom du fichier exporté :
/// - avec un titre :  ph-atelier-<titre>-<id de l'extrait>          (ex. ph-atelier-bilan-des-beninois-20261216-…)
/// - sans titre :     ph-atelier-<plateforme>-<compte>-<id de l'extrait>
/// L'id de l'extrait (date + 6 caractères aléatoires) garantit qu'aucun nom n'est pris deux fois.
pub fn identifiant(meta: &Value) -> String {
    let mut morceaux = vec!["ph".to_string(), "atelier".to_string()];
    let titre = nettoyer(meta["titre"].as_str().unwrap_or(""));
    if !titre.is_empty() {
        // 40 caractères au plus, coupés entre deux mots
        let mut court = String::new();
        for mot in titre.split('-') {
            if !court.is_empty() && court.len() + 1 + mot.len() > 40 {
                break;
            }
            if !court.is_empty() {
                court.push('-');
            }
            court.push_str(&mot[..mot.len().min(40)]);
        }
        morceaux.push(court);
    } else {
        let source = &meta["source"];
        for champ in ["plateforme", "compte"] {
            if let Some(v) = source[champ].as_str() {
                let n = nettoyer(v);
                if !n.is_empty() {
                    morceaux.push(n);
                }
            }
        }
    }
    let id = meta["id"].as_str().unwrap_or("x");
    morceaux.push(nettoyer(id));
    morceaux.join("-")
}

pub fn chemins(langue: &str, id_phrase: &str, extension_audio: &str) -> (String, String) {
    if langue == "gun" {
        (
            format!("data/phrases/{id_phrase}.yaml"),
            format!("audio/phrases/{id_phrase}.{extension_audio}"),
        )
    } else {
        (
            format!("data/langues/{langue}/phrases/{id_phrase}.yaml"),
            format!("audio/{langue}/phrases/{id_phrase}.{extension_audio}"),
        )
    }
}

fn texte(meta: &Value, champ: &str) -> String {
    meta[champ].as_str().unwrap_or("").trim().to_string()
}

pub fn yaml(meta: &Value, id_phrase: &str, chemin_audio: &str, contributeur: &str) -> Result<String, String> {
    let goun = texte(meta, "goun");
    if goun.is_empty() {
        return Err("la transcription est vide".into());
    }
    let types = ["expression", "phrase", "vers", "strophe", "proverbe", "dialogue"];
    let type_ = meta["type"].as_str().filter(|t| types.contains(t)).unwrap_or("phrase");

    let mut p = Map::new();
    p.insert("id".into(), json!(id_phrase));
    p.insert("type".into(), json!(type_));
    p.insert("goun".into(), json!(goun));

    let segmentation: Vec<Value> = meta["segmentation"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|s| {
            let form = s["form"].as_str()?.trim().to_string();
            if form.is_empty() {
                return None;
            }
            let mut m = Map::new();
            m.insert("form".into(), json!(form));
            for c in ["lemma", "entry", "gloss_fr"] {
                if let Some(v) = s[c].as_str().map(str::trim).filter(|v| !v.is_empty()) {
                    m.insert(c.into(), json!(v));
                }
            }
            Some(Value::Object(m))
        })
        .collect();
    if !segmentation.is_empty() {
        p.insert("segmentation".into(), Value::Array(segmentation));
    }
    for (champ, cle) in [("fr", "fr"), ("fr_literal", "fr_literal"), ("note", "meaning_note")] {
        let v = texte(meta, champ);
        if !v.is_empty() {
            p.insert(cle.into(), json!(v));
        }
    }

    let source = &meta["source"];
    let mut reference = source["url"].as_str().unwrap_or("").to_string();
    if let (Some(a), Some(b)) = (meta["position_debut"].as_f64(), meta["position_fin"].as_f64()) {
        if !reference.is_empty() {
            reference.push_str(&format!("#t={a}-{b}"));
        }
    }
    let mut src = Map::new();
    src.insert("corpus".into(), json!("atelier"));
    if !reference.is_empty() {
        src.insert("ref".into(), json!(reference));
    }
    src.insert("file".into(), json!(chemin_audio));
    p.insert("source".into(), Value::Object(src));

    p.insert("provenance".into(), json!({"origin": "contributeur"}));
    p.insert("status".into(), json!("proposed"));
    let mut tags = vec![json!("atelier")];
    if let Some(pf) = source["plateforme"].as_str() {
        tags.push(json!(nettoyer(pf)));
    }
    p.insert("tags".into(), Value::Array(tags));
    let jour = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut md = Map::new();
    if !contributeur.trim().is_empty() {
        md.insert("contributor".into(), json!(contributeur.trim()));
    }
    md.insert("created_at".into(), json!(jour));
    md.insert("updated_at".into(), json!(jour));
    p.insert("metadata".into(), Value::Object(md));

    let corps = serde_yaml::to_string(&Value::Object(p)).map_err(|e| e.to_string())?;
    // PyYAML (outils gunble) lirait une date nue comme un objet date : on la met entre guillemets.
    let corps: String = corps
        .lines()
        .map(|l| {
            for cle in ["created_at: ", "updated_at: "] {
                if let Some(v) = l.trim_start().strip_prefix(cle) {
                    if !v.starts_with('\'') {
                        let retrait = &l[..l.len() - l.trim_start().len()];
                        return format!("{retrait}{cle}'{v}'\n");
                    }
                }
            }
            format!("{l}\n")
        })
        .collect();
    let mut entete = String::from("# Extrait capturé avec l'Atelier — à vérifier par des locuteurs.\n");
    if let Some(t) = meta["titre"].as_str().map(str::trim).filter(|t| !t.is_empty()) {
        entete.push_str(&format!("# Titre : {}\n", t.replace('\n', " ")));
    }
    if let Some(compte) = source["compte"].as_str() {
        entete.push_str(&format!("# Voix : @{compte}  |  Plateforme : {}\n", source["plateforme"].as_str().unwrap_or("?")));
    }
    entete.push('\n');
    Ok(entete + &corps)
}

// ------------------------------------------------------------------ entrées du dictionnaire (mots proposés)
//
// gun    → data/entries/goun-<mot>-<nnn>.yaml
// autres → data/langues/<code>/entries/<code>-<mot>-<nnn>.yaml
// Elles partent en `status: proposed` : les locuteurs les valident ou les rejettent dans l'application Gunble.

pub const CATEGORIES: &[&str] = &[
    "nom", "nom_propre", "verbe", "adjectif", "adverbe", "pronom", "conjonction", "préposition", "postposition",
    "interjection", "numéral", "déterminant", "particule", "idéophone", "locution",
];

/// Un mot à proposer au dictionnaire.
#[derive(Clone, Debug)]
pub struct MotPropose {
    pub forme: String,
    pub sens_fr: String,
    pub pos: String,
    /// entrée existante dont on propose un autre sens : (id, mot)
    pub lie: Option<(String, String)>,
    /// la phrase où le mot a été entendu : (gun, fr)
    pub exemple: Option<(String, String)>,
    /// le son du mot, relatif au dossier audio/ du dépôt (extrait de type « mot »)
    pub audio: Option<String>,
}

/// Le mot en minuscules, sans tons ni signes, en lettres latines simples (pour l'identifiant).
pub fn ascii_mot(mot: &str) -> String {
    let mut s = String::new();
    for c in mot.to_lowercase().chars() {
        if ('\u{300}'..='\u{36f}').contains(&c) {
            continue;
        }
        let c = match c {
            'à' | 'â' | 'á' | 'ä' | 'ǎ' | 'ạ' => 'a',
            'é' | 'è' | 'ê' | 'ë' | 'ě' | 'ɛ' | 'ẹ' => 'e',
            'î' | 'ï' | 'í' | 'ì' | 'ǐ' | 'ị' => 'i',
            'ô' | 'ó' | 'ò' | 'ö' | 'ǒ' | 'ɔ' | 'ọ' => 'o',
            'û' | 'ù' | 'ú' | 'ü' | 'ǔ' | 'ụ' => 'u',
            'ɖ' | 'ḍ' => 'd',
            'ṣ' => 's',
            'ḥ' => 'h',
            'ṭ' => 't',
            'ŋ' | 'ṇ' | 'ñ' => 'n',
            'ɣ' => 'g',
            'ʋ' => 'v',
            c => c,
        };
        if c.is_ascii_alphanumeric() {
            s.push(c);
        }
    }
    s
}

pub fn prefixe_entree(langue: &str) -> String {
    if langue == "gun" { "goun".into() } else { langue.to_string() }
}

pub fn dossier_entrees(langue: &str) -> String {
    if langue == "gun" { "data/entries".into() } else { format!("data/langues/{langue}/entries") }
}

/// Les mots à proposer : la fiche elle-même si son type est « mot », sinon les mots découpés
/// marqués nouveau mot / nouveau sens qui ont un sens en français.
pub fn mots_proposes(meta: &Value) -> Result<Vec<MotPropose>, String> {
    let lie = |v: &Value| -> Option<(String, String)> {
        let id = v["lie"].as_str().or(v["entry"].as_str()).map(str::trim).filter(|x| !x.is_empty())?;
        Some((id.to_string(), v["lie_mot"].as_str().unwrap_or("").to_string()))
    };
    let pos_valide = |forme: &str, pos: &str| -> Result<String, String> {
        if CATEGORIES.contains(&pos) {
            Ok(pos.to_string())
        } else {
            Err(format!("choisis la catégorie (nom, verbe…) de « {forme} »"))
        }
    };
    let mut res = Vec::new();
    if meta["type"] == "mot" {
        let forme = texte(meta, "goun");
        let sens = texte(meta, "fr");
        if forme.is_empty() || sens.is_empty() {
            return Err("pour un mot, écris le mot et son sens en français".into());
        }
        let m = &meta["mot"];
        let proposer = m["proposer"].as_str().unwrap_or("mot");
        if proposer == "connu" {
            return Err(format!("« {forme} » existe déjà avec ce sens dans le dictionnaire : rien de nouveau à proposer"));
        }
        res.push(MotPropose {
            pos: pos_valide(&forme, m["pos"].as_str().unwrap_or(""))?,
            lie: if proposer == "sens" { lie(m) } else { None },
            forme,
            sens_fr: sens,
            exemple: None,
            audio: None,
        });
        return Ok(res);
    }
    let goun = texte(meta, "goun");
    let fr = texte(meta, "fr");
    for seg in meta["segmentation"].as_array().cloned().unwrap_or_default() {
        let proposer = seg["proposer"].as_str().unwrap_or("");
        let forme = seg["form"].as_str().unwrap_or("").trim().to_string();
        let sens = seg["gloss_fr"].as_str().unwrap_or("").trim().to_string();
        if !(proposer == "mot" || proposer == "sens") || forme.is_empty() || sens.is_empty() {
            continue;
        }
        res.push(MotPropose {
            pos: pos_valide(&forme, seg["pos"].as_str().unwrap_or(""))?,
            lie: if proposer == "sens" { lie(&seg) } else { None },
            forme,
            sens_fr: sens,
            exemple: (!goun.is_empty()).then(|| (goun.clone(), fr.clone())),
            audio: None,
        });
    }
    Ok(res)
}

pub fn yaml_entree(meta: &Value, id: &str, langue: &str, m: &MotPropose, contributeur: &str) -> Result<String, String> {
    let mot = m.forme.to_lowercase();
    let source = &meta["source"];
    let mut reference = source["url"].as_str().unwrap_or("").to_string();
    if let (Some(a), Some(b)) = (meta["position_debut"].as_f64(), meta["position_fin"].as_f64()) {
        if !reference.is_empty() {
            reference.push_str(&format!("#t={a}-{b}"));
        }
    }
    let mut sens = Map::new();
    sens.insert("id".into(), json!(1));
    sens.insert("definition_fr".into(), json!(m.sens_fr));
    if let Some((g, f)) = &m.exemple {
        let mut ex = Map::new();
        ex.insert("goun".into(), json!(g));
        if !f.is_empty() {
            ex.insert("fr".into(), json!(f));
        }
        let pf = source["plateforme"].as_str().unwrap_or("enregistrement");
        ex.insert("source".into(), json!(if reference.is_empty() { format!("Atelier ({pf})") } else { format!("Atelier ({pf}) — {reference}") }));
        if f.is_empty() {
            // sans traduction, le schéma demande une référence de la forme corpus:numéro
            let chiffres: String = meta["id"].as_str().unwrap_or("0").chars().filter(char::is_ascii_digit).collect();
            ex.insert("ref".into(), json!(format!("atelier:{chiffres}")));
        }
        sens.insert("examples".into(), json!([Value::Object(ex)]));
    }
    sens.insert("translations".into(), json!({"fr": m.sens_fr}));

    let mut e = Map::new();
    e.insert("id".into(), json!(id));
    if langue != "gun" {
        e.insert("language".into(), json!(langue));
    }
    e.insert("headword".into(), json!(mot));
    e.insert("headword_ascii".into(), json!(ascii_mot(&mot)));
    e.insert("pos".into(), json!(m.pos));
    e.insert("senses".into(), json!([Value::Object(sens)]));
    if let Some((lid, lmot)) = &m.lie {
        let mut r = Map::new();
        r.insert("id".into(), json!(lid));
        if !lmot.is_empty() {
            r.insert("headword".into(), json!(lmot));
        }
        r.insert("relation".into(), json!("voir_aussi"));
        e.insert("related_entries".into(), json!([Value::Object(r)]));
    }
    if let Some(a) = &m.audio {
        let mut au = Map::new();
        au.insert("file".into(), json!(a));
        if let Some(c) = source["compte"].as_str() {
            au.insert("speaker".into(), json!(format!("@{c}")));
        }
        e.insert("audio".into(), json!([Value::Object(au)]));
    }
    let mut questions = Vec::new();
    if let Some((lid, _)) = &m.lie {
        questions.push(json!(format!("Autre sens proposé pour {lid} : à confirmer par des locuteurs.")));
    }
    questions.push(json!("Tons et transcription phonétique à établir par des locuteurs."));
    let mut prov = Map::new();
    prov.insert("origin".into(), json!("contributeur"));
    prov.insert("generator".into(), json!("Atelier"));
    if !reference.is_empty() {
        prov.insert("corpus_refs".into(), json!([reference]));
    }
    prov.insert("open_questions".into(), Value::Array(questions));
    e.insert("provenance".into(), Value::Object(prov));
    let jour = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut md = Map::new();
    if !contributeur.trim().is_empty() {
        md.insert("contributor".into(), json!(contributeur.trim()));
    }
    md.insert("source".into(), json!(if reference.is_empty() { "Atelier".to_string() } else { format!("Atelier — {reference}") }));
    md.insert("created_at".into(), json!(jour));
    md.insert("updated_at".into(), json!(jour));
    md.insert("version".into(), json!(1));
    e.insert("metadata".into(), Value::Object(md));
    e.insert("status".into(), json!("proposed"));
    let mut tags = vec![json!("atelier")];
    if let Some(pf) = source["plateforme"].as_str() {
        tags.push(json!(nettoyer(pf)));
    }
    e.insert("tags".into(), Value::Array(tags));

    let corps = serde_yaml::to_string(&Value::Object(e)).map_err(|e| e.to_string())?;
    let corps: String = corps
        .lines()
        .map(|l| {
            for cle in ["created_at: ", "updated_at: "] {
                if let Some(v) = l.trim_start().strip_prefix(cle) {
                    if !v.starts_with('\'') {
                        let retrait = &l[..l.len() - l.trim_start().len()];
                        return format!("{retrait}{cle}'{v}'\n");
                    }
                }
            }
            format!("{l}\n")
        })
        .collect();
    let mut entete = String::from("# Mot proposé avec l'Atelier — à valider ou rejeter par les locuteurs dans l'application Gunble.\n");
    if let Some(t) = meta["titre"].as_str().map(str::trim).filter(|t| !t.is_empty()) {
        entete.push_str(&format!("# Entendu dans : {}\n", t.replace('\n', " ")));
    }
    if let Some((lid, _)) = &m.lie {
        entete.push_str(&format!("# Nouveau sens d'un mot qui existe déjà : {lid}\n"));
    }
    entete.push('\n');
    Ok(entete + &corps)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exemple() -> Value {
        json!({
            "id": "20261216-090858-8a860b",
            "langue": "gun",
            "type": "phrase",
            "source": {"url": "https://www.tiktok.com/@ami_test/video/123", "plateforme": "tiktok", "compte": "Ami_Test"},
            "position_debut": 12.3, "position_fin": 15.8,
            "goun": "A ko yí akuɛ", "fr": "Tu as reçu de l'argent", "fr_literal": "", "note": "",
            "segmentation": [{"form": "A", "entry": "goun-a-001", "gloss_fr": "tu"}, {"form": "akuɛ", "entry": "", "gloss_fr": ""}]
        })
    }

    #[test]
    fn identifiant_conforme() {
        let id = identifiant(&exemple());
        assert_eq!(id, "ph-atelier-tiktok-ami-test-20261216-090858-8a860b");
        assert!(id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'));
    }

    #[test]
    fn identifiant_avec_titre() {
        let mut m = exemple();
        m["titre"] = json!("Actions et perceptions : Les béninois jugent le bilan");
        assert_eq!(identifiant(&m), "ph-atelier-actions-et-perceptions-les-beninois-20261216-090858-8a860b");
    }

    #[test]
    fn signes_ignores() {
        // h + point en dessous (combinant), ɛ + ton haut (combinant), ṣ précomposé
        assert_eq!(nettoyer("ḥe ɛ\u{301} ṣɔ"), "he-e-so");
        assert_eq!(nettoyer("Iya h\u{323}e"), "iya-he");
    }

    #[test]
    fn mots_a_proposer() {
        let mut m = exemple();
        m["titre"] = json!("Allumettes");
        m["goun"] = json!("Ṣanan ɖé");
        m["segmentation"] = json!([
            {"form": "Ṣanan", "entry": "", "gloss_fr": "allumette", "pos": "nom", "proposer": "mot"},
            {"form": "ɖé", "entry": "goun-de-001", "lie_mot": "ɖé", "gloss_fr": "un, une", "pos": "déterminant", "proposer": "sens"},
            {"form": "A", "entry": "goun-a-001", "gloss_fr": "tu", "proposer": "connu"},
            {"form": "xo", "entry": "", "gloss_fr": "", "proposer": "mot"}
        ]);
        let mots = mots_proposes(&m).unwrap();
        assert_eq!(mots.len(), 2);
        assert_eq!(ascii_mot(&mots[0].forme), "sanan");
        assert_eq!(ascii_mot("ɖɔ̌"), "do");
        let y = yaml_entree(&m, "goun-sanan-001", "gun", &mots[0], "Jules").unwrap();
        assert!(y.contains("headword: ṣanan"));
        assert!(y.contains("status: proposed"));
        assert!(y.contains("goun: Ṣanan ɖé"));
        std::fs::write(std::env::temp_dir().join("goun-sanan-001.yaml"), &y).unwrap();
        let y2 = yaml_entree(&m, "goun-de-002", "gun", &mots[1], "Jules").unwrap();
        assert!(y2.contains("relation: voir_aussi"));
        std::fs::write(std::env::temp_dir().join("goun-de-002.yaml"), &y2).unwrap();
        // catégorie manquante : refus clair
        m["segmentation"][0]["pos"] = json!("");
        assert!(mots_proposes(&m).unwrap_err().contains("Ṣanan"));
        // fiche de type « mot »
        let mut w = exemple();
        w["type"] = json!("mot");
        w["goun"] = json!("Ṣanan");
        w["fr"] = json!("allumette");
        w["mot"] = json!({"proposer": "mot", "pos": "nom"});
        let mut mw = mots_proposes(&w).unwrap();
        mw[0].audio = Some("entries/goun-sanan-001.ogg".into());
        let yw = yaml_entree(&w, "goun-sanan-001", "gun", &mw[0], "").unwrap();
        assert!(yw.contains("file: entries/goun-sanan-001.ogg"));
        std::fs::write(std::env::temp_dir().join("goun-sanan-mot.yaml"), &yw).unwrap();
    }

    #[test]
    fn yaml_genere() {
        let m = exemple();
        let id = identifiant(&m);
        let (y, a) = chemins("gun", &id, "ogg");
        assert_eq!(y, format!("data/phrases/{id}.yaml"));
        let texte = yaml(&m, &id, &a, "Jules").unwrap();
        std::fs::write(std::env::temp_dir().join("atelier-test.yaml"), &texte).unwrap();
        assert!(texte.contains("goun: A ko yí akuɛ"));
        assert!(texte.contains("#t=12.3-15.8"));
        assert!(yaml(&json!({"goun": " "}), "ph-x", "a", "").is_err());
    }
}
