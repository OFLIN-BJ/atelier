//! Programmes externes : ffmpeg (s'il est installé), git, ouverture de liens.

use serde_json::{json, Value};
use std::path::Path;
use std::process::{Command, Output};

/// Une commande qui n'ouvre pas de fenêtre noire sous Windows.
pub fn commande(programme: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(programme);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

pub fn chemin_ffmpeg(reglage: &str) -> String {
    if reglage.trim().is_empty() {
        "ffmpeg".into()
    } else {
        reglage.trim().into()
    }
}

/// { present, version, chemin } — version = « 8.1-full_build-www.gyan.dev » par exemple.
pub fn etat_ffmpeg(chemin: &str) -> Value {
    match commande(chemin).arg("-version").output() {
        Ok(o) if o.status.success() => {
            let texte = String::from_utf8_lossy(&o.stdout);
            let premiere = texte.lines().next().unwrap_or("");
            let version = premiere
                .strip_prefix("ffmpeg version ")
                .and_then(|r| r.split_whitespace().next())
                .unwrap_or(premiere);
            json!({"present": true, "version": version, "chemin": chemin,
                   "opus": texte.contains("--enable-libopus")})
        }
        _ => json!({"present": false, "version": null, "chemin": chemin, "opus": false}),
    }
}

fn erreur_sortie(o: &Output) -> String {
    let e = String::from_utf8_lossy(&o.stderr);
    let e = e.trim();
    let dernier: Vec<&str> = e.lines().rev().take(3).collect();
    dernier.into_iter().rev().collect::<Vec<_>>().join(" | ")
}

/// Découpe [debut, fin], filtre et encode en Opus mono (.ogg).
pub fn ffmpeg_rendu(
    ffmpeg: &str,
    entree: &Path,
    sortie: &Path,
    debut: f64,
    fin: Option<f64>,
    filtres: &[String],
) -> Result<(), String> {
    let mut c = commande(ffmpeg);
    c.args(["-y", "-loglevel", "error"]);
    if debut > 0.0 {
        c.args(["-ss", &format!("{debut:.3}")]);
    }
    if let Some(f) = fin {
        c.args(["-to", &format!("{f:.3}")]);
    }
    c.arg("-i").arg(entree);
    if !filtres.is_empty() {
        c.args(["-af", &filtres.join(",")]);
    }
    c.args(["-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "48k", "-vn"]);
    c.arg(sortie);
    let o = c.output().map_err(|e| format!("ffmpeg introuvable : {e}"))?;
    if o.status.success() {
        Ok(())
    } else {
        Err(format!("ffmpeg : {}", erreur_sortie(&o)))
    }
}

pub fn git(depot: &Path, args: &[&str]) -> Result<String, String> {
    let o = commande("git")
        .arg("-C")
        .arg(depot)
        .args(args)
        .output()
        .map_err(|e| format!("git introuvable : {e}"))?;
    if o.status.success() {
        Ok(String::from_utf8_lossy(&o.stdout).trim().to_string())
    } else {
        Err(format!("git {} : {}", args.join(" "), erreur_sortie(&o)))
    }
}

/// Ouvre un lien http(s) dans le navigateur par défaut (et rien d'autre).
pub fn ouvrir_lien(url: &str) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("lien refusé".into());
    }
    #[cfg(windows)]
    let r = commande("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(target_os = "macos")]
    let r = commande("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = commande("xdg-open").arg(url).spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
}

/// https://github.com/OWNER/REPO(.git) ou git@github.com:OWNER/REPO.git → https://github.com/OWNER/REPO
pub fn url_github(remote: &str) -> Option<String> {
    let r = remote.trim().trim_end_matches(".git");
    if let Some(reste) = r.strip_prefix("git@github.com:") {
        return Some(format!("https://github.com/{reste}"));
    }
    if r.starts_with("https://github.com/") {
        return Some(r.to_string());
    }
    None
}

/// Ouvre l'explorateur de fichiers, en sélectionnant `fichier` s'il est donné.
pub fn montrer_dans_explorateur(dossier: &Path, fichier: Option<&Path>) -> Result<(), String> {
    #[cfg(windows)]
    let r = match fichier {
        Some(f) => commande("explorer").arg(format!("/select,{}", f.display())).spawn(),
        None => commande("explorer").arg(dossier).spawn(),
    };
    #[cfg(target_os = "macos")]
    let r = match fichier {
        Some(f) => commande("open").arg("-R").arg(f).spawn(),
        None => commande("open").arg(dossier).spawn(),
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = {
        let _ = fichier;
        commande("xdg-open").arg(dossier).spawn()
    };
    r.map(|_| ()).map_err(|e| e.to_string())
}
