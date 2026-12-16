//! Rendu audio par ffmpeg : découpe, nettoyage, silences insérés, volume, fondus.
//!
//! Tout est décrit dans `meta.edition` :
//!   debut, fin            sélection dans l'enregistrement d'origine (secondes ; fin = null → jusqu'au bout)
//!   duree_source          durée de l'enregistrement d'origine (fournie par l'interface)
//!   debruitage, volume    nettoyage (volume = égalisation EBU R128)
//!   gain_db               volume en plus ou en moins, après l'égalisation
//!   fondu_entree, fondu_sortie   durées des fondus (secondes)
//!   silences              [{ t, duree }] : silence de `duree` s inséré à l'instant `t` de l'original  (3 s au plus)
//!
//! La vitesse de lecture de l'Atelier (0,5×, 0,75×) sert seulement à écouter : elle n'est
//! jamais appliquée au fichier, qui garde le débit naturel de la voix.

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
    pub debut: f64,
    pub fin: Option<f64>,
    pub graphe: String,
    pub duree_finale: f64,
}

/// Construit le graphe de filtres ffmpeg (entrée [0:a], sortie [out]).
pub fn plan(edition: &Value) -> Plan {
    let debut = nombre(&edition["debut"]).max(0.0);
    let fin = edition["fin"].as_f64().filter(|f| *f > debut);
    let duree_source = nombre(&edition["duree_source"]);
    let longueur = match fin {
        Some(f) => f - debut,
        None if duree_source > debut => duree_source - debut,
        None => 0.0,
    };

    // silences : positions relatives au début de la sélection, dans l'ordre
    let mut silences: Vec<(f64, f64)> = edition["silences"]
        .as_array()
        .map(|l| {
            l.iter()
                .map(|s| (nombre(&s["t"]) - debut, nombre(&s["duree"]).min(3.0)))
                .filter(|(t, d)| *d > 0.0 && *t > 0.0 && (longueur == 0.0 || *t < longueur))
                .collect()
        })
        .unwrap_or_default();
    silences.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());

    let mut avant = vec!["aformat=sample_rates=48000:channel_layouts=mono".to_string()];
    if edition["debruitage"].as_bool().unwrap_or(false) {
        avant.push("highpass=f=70".into());
        avant.push("afftdn=nf=-25".into());
    }

    let mut g = String::new();
    if silences.is_empty() {
        g.push_str(&format!("[0:a]{}[a];", avant.join(",")));
    } else {
        let n = silences.len();
        g.push_str(&format!("[0:a]{},asplit={}", avant.join(","), n + 1));
        for i in 0..=n {
            g.push_str(&format!("[p{i}]"));
        }
        g.push(';');
        let mut concat = String::new();
        let mut precedent = 0.0;
        for (i, (t, d)) in silences.iter().enumerate() {
            g.push_str(&format!("[p{i}]atrim=start={precedent:.3}:end={t:.3},asetpts=PTS-STARTPTS[s{i}];"));
            g.push_str(&format!("anullsrc=r=48000:cl=mono,atrim=duration={d:.3},asetpts=PTS-STARTPTS[z{i}];"));
            concat.push_str(&format!("[s{i}][z{i}]"));
            precedent = *t;
        }
        g.push_str(&format!("[p{n}]atrim=start={precedent:.3},asetpts=PTS-STARTPTS[s{n}];"));
        concat.push_str(&format!("[s{n}]"));
        g.push_str(&format!("{concat}concat=n={}:v=0:a=1[a];", 2 * n + 1));
    }

    let duree_finale = longueur + silences.iter().map(|s| s.1).sum::<f64>();
    let mut apres: Vec<String> = Vec::new();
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

    Plan { debut, fin, graphe: g, duree_finale }
}

pub fn rendre(ffmpeg: &str, entree: &Path, sortie: &Path, edition: &Value, format: Format) -> Result<(), String> {
    let p = plan(edition);
    let mut c = outils::commande(ffmpeg);
    c.args(["-y", "-loglevel", "error"]);
    if p.debut > 0.0 {
        c.args(["-ss", &format!("{:.3}", p.debut)]);
    }
    if let Some(f) = p.fin {
        c.args(["-to", &format!("{f:.3}")]);
    }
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
    fn graphe_simple() {
        let p = plan(&json!({"debut": 1.0, "fin": 3.0, "volume": true}));
        assert_eq!(p.duree_finale, 2.0);
        assert!(p.graphe.starts_with("[0:a]aformat"));
        assert!(p.graphe.contains("loudnorm"));
        assert!(p.graphe.ends_with("[out]"));
    }

    #[test]
    fn graphe_silences_fondus() {
        let p = plan(&json!({
            "debut": 1.0, "fin": null, "duree_source": 5.0,
            "silences": [{"t": 3.0, "duree": 0.5}, {"t": 2.0, "duree": 0.25}, {"t": 9.0, "duree": 1}],
            "fondu_entree": 0.2, "fondu_sortie": 0.3, "gain_db": -3
        }));
        // 4 s de sélection + 0,75 s de silences (celui à 9 s est hors sélection)
        assert!((p.duree_finale - 4.75).abs() < 1e-9);
        assert!(p.graphe.contains("asplit=3"));
        assert!(p.graphe.contains("concat=n=5"));
        assert!(p.graphe.contains("atrim=start=0.000:end=1.000"));
        assert!(p.graphe.contains("afade=t=out:st=4.450:d=0.300"));
        assert!(p.graphe.contains("volume=-3.0dB"));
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
        let e = json!({"debut": 0.5, "fin": null, "duree_source": 3.0, "debruitage": true, "volume": true,
            "silences": [{"t": 1.5, "duree": 0.5}], "fondu_entree": 0.2, "fondu_sortie": 0.4, "gain_db": -2});
        rendre("ffmpeg", Path::new("/tmp/test.webm"), Path::new("/tmp/essai.ogg"), &e, Format::Opus).unwrap();
        rendre("ffmpeg", Path::new("/tmp/test.webm"), Path::new("/tmp/essai.wav"), &e, Format::Wav).unwrap();
    }
}
