//! Rendu audio par ffmpeg : découpe, nettoyage, silences insérés, volume, fondus.
//!
//! Tout est décrit dans `meta.edition` :
//!   pistes                le montage : [{ de, a }] morceaux de l'original, [{ silence }] blancs (3 s max)
//!   debut, fin, silences  ancien format (avant les pistes), encore lu
//!   duree_source          durée de l'enregistrement d'origine (fournie par l'interface)
//!   vitesse               vitesse du fichier (0,5 à 2 ; la voix garde sa hauteur)
//!   debruitage, volume    nettoyage (volume = égalisation EBU R128)
//!   gain_db               volume en plus ou en moins, après l'égalisation
//!   fondu_entree, fondu_sortie   durées des fondus (secondes)
//!   silences              [{ t, duree }] : silence de `duree` s inséré à l'instant `t` de l'original  (3 s au plus)
//!
//! La vitesse d'écoute de l'Atelier ne touche pas le fichier ; seule `vitesse` le fait.

use crate::outils;
use serde_json::Value;
use std::path::Path;

pub enum Format {
    Opus,
    Wav,
}

fn nombre(v: &Value) -> f64 {
    v.as_f64().filter(|x| x.is_finite()).unwrap_or(0.0)
}

pub struct Plan {
    pub graphe: String,
    pub duree_finale: f64,
}

enum Morceau {
    Son(f64, f64),
    Blanc(f64),
}

/// Le montage : `edition.pistes` s'il existe, sinon l'ancien format (debut / fin / silences).
fn morceaux(edition: &Value) -> Vec<Morceau> {
    if let Some(liste) = edition["pistes"].as_array().filter(|l| !l.is_empty()) {
        return liste
            .iter()
            .filter_map(|p| {
                if p.get("silence").map(|v| !v.is_null()).unwrap_or(false) {
                    let d = nombre(&p["silence"]).min(3.0);
                    (d > 0.0).then_some(Morceau::Blanc(d))
                } else {
                    let (de, a) = (nombre(&p["de"]).max(0.0), nombre(&p["a"]));
                    (a > de).then_some(Morceau::Son(de, a))
                }
            })
            .collect();
    }
    let debut = nombre(&edition["debut"]).max(0.0);
    let fin = edition["fin"]
        .as_f64()
        .filter(|f| *f > debut)
        .unwrap_or_else(|| nombre(&edition["duree_source"]).max(debut + 0.01));
    let mut silences: Vec<(f64, f64)> = edition["silences"]
        .as_array()
        .map(|l| {
            l.iter()
                .map(|s| (nombre(&s["t"]), nombre(&s["duree"]).min(3.0)))
                .filter(|(t, d)| *d > 0.0 && *t > debut && *t < fin)
                .collect()
        })
        .unwrap_or_default();
    silences.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    let mut res = Vec::new();
    let mut t = debut;
    for (s, d) in silences {
        res.push(Morceau::Son(t, s));
        res.push(Morceau::Blanc(d));
        t = s;
    }
    res.push(Morceau::Son(t, fin));
    res
}

/// Construit le graphe de filtres ffmpeg (entrée [0:a], sortie [out]).
pub fn plan(edition: &Value) -> Plan {
    let liste = morceaux(edition);
    let nb_sons = liste.iter().filter(|m| matches!(m, Morceau::Son(..))).count();

    let mut avant = vec!["aformat=sample_rates=48000:channel_layouts=mono".to_string()];
    if edition["debruitage"].as_bool().unwrap_or(false) {
        avant.push("highpass=f=70".into());
        avant.push("afftdn=nf=-25".into());
    }

    let mut g = String::new();
    if nb_sons > 1 {
        g.push_str(&format!("[0:a]{},asplit={}", avant.join(","), nb_sons));
        for i in 0..nb_sons {
            g.push_str(&format!("[p{i}]"));
        }
        g.push(';');
    } else {
        g.push_str(&format!("[0:a]{}[p0];", avant.join(",")));
    }
    let mut concat = String::new();
    let (mut i_son, mut duree) = (0, 0.0);
    for (k, m) in liste.iter().enumerate() {
        match m {
            Morceau::Son(de, a) => {
                g.push_str(&format!("[p{i_son}]atrim=start={de:.3}:end={a:.3},asetpts=PTS-STARTPTS[m{k}];"));
                i_son += 1;
                duree += a - de;
            }
            Morceau::Blanc(d) => {
                g.push_str(&format!("anullsrc=r=48000:cl=mono,atrim=duration={d:.3},asetpts=PTS-STARTPTS[m{k}];"));
                duree += d;
            }
        }
        concat.push_str(&format!("[m{k}]"));
    }
    if liste.is_empty() {
        g.push_str("[p0]anull[a];");
    } else {
        g.push_str(&format!("{concat}concat=n={}:v=0:a=1[a];", liste.len()));
    }

    let mut apres: Vec<String> = Vec::new();
    // vitesse du fichier (sans changer la hauteur de la voix)
    let vitesse = edition["vitesse"].as_f64().filter(|v| v.is_finite() && *v > 0.0).unwrap_or(1.0).clamp(0.5, 2.0);
    if (vitesse - 1.0).abs() > 0.001 {
        apres.push(format!("atempo={vitesse:.3}"));
    }
    let duree_finale = duree / vitesse;
    if edition["volume"].as_bool().unwrap_or(false) {
        apres.push("loudnorm=I=-18:TP=-2:LRA=11".into());
    }
    let gain = nombre(&edition["gain_db"]).clamp(-24.0, 24.0);
    if gain.abs() >= 0.1 {
        apres.push(format!("volume={gain:.1}dB"));
    }
    let fe = nombre(&edition["fondu_entree"]).clamp(0.0, 5.0);
    if fe > 0.0 {
        apres.push(format!("afade=t=in:st=0:d={fe:.3}"));
    }
    let fs = nombre(&edition["fondu_sortie"]).clamp(0.0, 5.0);
    if fs > 0.0 && duree_finale > 0.0 {
        let st = (duree_finale - fs).max(0.0);
        apres.push(format!("afade=t=out:st={st:.3}:d={fs:.3}"));
    }
    apres.push("aresample=48000".into());
    g.push_str(&format!("[a]{}[out]", apres.join(",")));

    Plan { graphe: g, duree_finale }
}

pub fn rendre(ffmpeg: &str, entree: &Path, sortie: &Path, edition: &Value, format: Format) -> Result<(), String> {
    let p = plan(edition);
    let mut c = outils::commande(ffmpeg);
    c.args(["-y", "-loglevel", "error"]);
    c.arg("-i").arg(entree);
    c.args(["-filter_complex", &p.graphe, "-map", "[out]", "-ac", "1", "-vn"]);
    match format {
        Format::Opus => c.args(["-c:a", "libopus", "-b:a", "48k"]),
        Format::Wav => c.args(["-c:a", "pcm_s16le"]),
    };
    c.arg(sortie);
    let o = c.output().map_err(|e| format!("ffmpeg introuvable : {e}"))?;
    if o.status.success() {
        Ok(())
    } else {
        let e = String::from_utf8_lossy(&o.stderr);
        Err(format!("ffmpeg : {}", e.trim().lines().last().unwrap_or("erreur")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ancien_format() {
        let p = plan(&json!({"debut": 1.0, "fin": 3.0, "volume": true}));
        assert_eq!(p.duree_finale, 2.0);
        assert!(p.graphe.contains("atrim=start=1.000:end=3.000"));
        assert!(p.graphe.contains("loudnorm"));
        assert!(p.graphe.ends_with("[out]"));
    }

    #[test]
    fn ancien_format_silences() {
        let p = plan(&json!({
            "debut": 1.0, "fin": null, "duree_source": 5.0,
            "silences": [{"t": 3.0, "duree": 0.5}, {"t": 2.0, "duree": 0.25}, {"t": 9.0, "duree": 1}],
            "fondu_entree": 0.2, "fondu_sortie": 0.3, "gain_db": -3
        }));
        assert!((p.duree_finale - 4.75).abs() < 1e-9);
        assert!(p.graphe.contains("asplit=3"));
        assert!(p.graphe.contains("concat=n=5"));
        assert!(p.graphe.contains("afade=t=out:st=4.450:d=0.300"));
        assert!(p.graphe.contains("volume=-3.0dB"));
    }

    #[test]
    fn montage_et_vitesse() {
        let p = plan(&json!({
            "pistes": [{"de": 0.5, "a": 1.5}, {"silence": 0.5}, {"de": 2.0, "a": 3.0}, {"silence": 9}],
            "vitesse": 0.5, "fondu_sortie": 0.2
        }));
        // 1 + 0,5 + 1 + 3 (silence plafonné) = 5,5 s, ralenti ×0,5 → 11 s
        assert!((p.duree_finale - 11.0).abs() < 1e-9);
        assert!(p.graphe.contains("asplit=2"));
        assert!(p.graphe.contains("concat=n=4"));
        assert!(p.graphe.contains("atempo=0.500"));
        assert!(p.graphe.contains("afade=t=out:st=10.800:d=0.200"));
    }
}

#[cfg(test)]
mod essai_ffmpeg {
    use super::*;
    use serde_json::json;
    // Lancé seulement à la main : cargo test essai_reel -- --ignored
    #[test]
    #[ignore]
    fn essai_reel() {
        let e = json!({"pistes": [{"de": 0.5, "a": 1.5}, {"silence": 0.5}, {"de": 1.5, "a": 3.0}],
            "debruitage": true, "volume": true, "vitesse": 0.75, "fondu_entree": 0.2, "fondu_sortie": 0.4, "gain_db": -2});
        rendre("ffmpeg", Path::new("/tmp/test.webm"), Path::new("/tmp/essai.ogg"), &e, Format::Opus).unwrap();
        rendre("ffmpeg", Path::new("/tmp/test.webm"), Path::new("/tmp/essai.wav"), &e, Format::Wav).unwrap();
    }
}
