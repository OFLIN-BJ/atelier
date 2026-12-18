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
