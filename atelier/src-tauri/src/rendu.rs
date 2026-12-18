//! Rendu audio par ffmpeg.
//!
//! Depuis la 0.5, le principe est : **ce que tu entends dans l'Atelier = ce qui sort**.
//! Le montage (clips, blancs, gains, fondus, volume, normalisation) est calculé par l'interface,
//! qui l'écoute et l'exporte avec le même moteur. ffmpeg ne sert plus qu'à deux choses :
//!
//!   1. `traiter_source` : préparer la source que l'interface écoute ET exporte
//!      (débruitage, vitesse et hauteur de voix, appliqués à l'enregistrement entier) ;
//!   2. `encoder` : transformer le WAV rendu par l'interface en .ogg (Opus), sans aucun filtre.
//!
//! Comme les deux passent par le même fichier, l'écoute et l'export ne peuvent plus diverger.

use crate::outils;
use std::path::Path;

#[allow(dead_code)]
pub enum Format {
    Opus,
    Wav,
}

/// Débruitage (0 à 100), vitesse (0,5 à 2) et hauteur (−12 à +12 demi-tons, par demi-ton entier ou demi)
/// ramenés aux pas utilisés par l'interface.
pub fn parametres(debruitage: f64, vitesse: f64, hauteur: f64) -> (u32, f64, f64) {
    let d = if debruitage.is_finite() { (debruitage.clamp(0.0, 100.0) / 5.0).round() as u32 * 5 } else { 0 };
    let v = if vitesse.is_finite() && vitesse > 0.0 { (vitesse.clamp(0.5, 2.0) * 100.0).round() / 100.0 } else { 1.0 };
    let h = if hauteur.is_finite() { (hauteur.clamp(-12.0, 12.0) * 2.0).round() / 2.0 } else { 0.0 };
    (d, v, h)
}

/// atempo n'accepte que 0,5 à 2 : on enchaîne plusieurs atempo au besoin.
fn chaine_tempo(mut x: f64) -> Vec<String> {
    let mut f = Vec::new();
    while x > 2.0 {
        f.push("atempo=2".to_string());
        x /= 2.0;
    }
    while x < 0.5 {
        f.push("atempo=0.5".to_string());
        x /= 0.5;
    }
    if (x - 1.0).abs() > 0.0005 {
        f.push(format!("atempo={x:.4}"));
    }
    f
}

/// Chaîne de filtres ffmpeg pour la source traitée.
/// Hauteur : on lit le son plus vite ou plus lentement (la voix monte ou descend),
/// puis atempo lui rend sa durée : seule la hauteur change, pas le débit.
pub fn filtres_source(debruitage: u32, vitesse: f64, hauteur: f64) -> String {
    let mut f = vec!["aformat=sample_rates=48000:channel_layouts=mono".to_string()];
    if debruitage > 0 {
        // 5 % → réduction légère (7,5 dB), 100 % → forte (36 dB)
        let nr = 6.0 + 0.3 * debruitage as f64;
        f.push("highpass=f=70".into());
        f.push(format!("afftdn=nr={nr:.1}:nf=-25"));
    }
    let mut tempo = vitesse;
    if hauteur.abs() > 0.01 {
        let facteur = 2f64.powf(hauteur / 12.0);
        f.push(format!("asetrate={:.0}", 48000.0 * facteur));
        f.push("aresample=48000".into());
        tempo /= facteur;
    }
    f.extend(chaine_tempo(tempo));
    f.join(",")
}

fn lancer(mut c: std::process::Command) -> Result<(), String> {
    let o = c.output().map_err(|e| format!("ffmpeg introuvable : {e}"))?;
    if o.status.success() {
        Ok(())
    } else {
        let e = String::from_utf8_lossy(&o.stderr);
        Err(format!("ffmpeg : {}", e.trim().lines().last().unwrap_or("erreur")))
    }
}

/// Source traitée (WAV 48 kHz mono 16 bits) : débruitage et vitesse sur tout l'enregistrement.
pub fn traiter_source(ffmpeg: &str, entree: &Path, sortie: &Path, debruitage: u32, vitesse: f64, hauteur: f64) -> Result<(), String> {
    let mut c = outils::commande(ffmpeg);
    c.args(["-y", "-loglevel", "error"]);
    c.arg("-i").arg(entree);
    c.args(["-vn", "-af", &filtres_source(debruitage, vitesse, hauteur), "-ac", "1", "-c:a", "pcm_s16le"]);
    c.arg(sortie);
    lancer(c)
}

/// Encode le WAV rendu par l'interface, tel quel (aucun filtre).
pub fn encoder(ffmpeg: &str, wav: &Path, sortie: &Path, format: Format) -> Result<(), String> {
    let mut c = outils::commande(ffmpeg);
    c.args(["-y", "-loglevel", "error"]);
    c.arg("-i").arg(wav);
    c.args(["-vn", "-ac", "1"]);
    match format {
        Format::Opus => c.args(["-c:a", "libopus", "-b:a", "64k"]),
        Format::Wav => c.args(["-c:a", "pcm_s16le"]),
    };
    c.arg(sortie);
    lancer(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pas_des_parametres() {
        assert_eq!(parametres(52.0, 0.749, 2.3), (50, 0.75, 2.5));
        assert_eq!(parametres(-3.0, 9.0, -40.0), (0, 2.0, -12.0));
        assert_eq!(parametres(f64::NAN, f64::NAN, f64::NAN), (0, 1.0, 0.0));
    }

    #[test]
    fn filtres() {
        assert_eq!(filtres_source(0, 1.0, 0.0), "aformat=sample_rates=48000:channel_layouts=mono");
        let f = filtres_source(50, 0.75, 0.0);
        assert!(f.contains("highpass=f=70"));
        assert!(f.contains("afftdn=nr=21.0:nf=-25"));
        assert!(f.ends_with("atempo=0.7500"));
    }

    #[test]
    fn hauteur() {
        // une octave plus haut : lu 2× plus vite, puis ramené à la même durée
        let f = filtres_source(0, 1.0, 12.0);
        assert!(f.contains("asetrate=96000,aresample=48000,atempo=0.5000"));
        // une octave plus bas et ralenti : 0,5 / 0,5 = 1 → atempo inutile
        assert!(!filtres_source(0, 0.5, -12.0).contains("atempo"));
        // octave plus haut et ralenti : 0,5 / 2 = 0,25 → deux atempo enchaînés
        assert!(filtres_source(0, 0.5, 12.0).ends_with("atempo=0.5,atempo=0.5000"));
    }
}

#[cfg(test)]
mod essai_ffmpeg {
    use super::*;
    // Lancé seulement à la main : cargo test essai_reel -- --ignored
    #[test]
    #[ignore]
    fn essai_reel() {
        traiter_source("ffmpeg", Path::new("/tmp/test.webm"), Path::new("/tmp/source.wav"), 50, 0.75, -3.0).unwrap();
        encoder("ffmpeg", Path::new("/tmp/source.wav"), Path::new("/tmp/essai.ogg"), Format::Opus).unwrap();
    }
}
