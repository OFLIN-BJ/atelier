//! La copie du dépôt gunble qui appartient à l'Atelier.
//!
//! L'Atelier ne touche JAMAIS à ton propre clone de gunble. Il garde sa copie à lui, légère
//! (dernier commit seulement, et seulement les dossiers utiles), dans ses données :
//!
//!   <données>/gunble/    copie de travail de l'Atelier (dist/v1, schema, data/phrases, audio…)
//!   <données>/export/    fichiers exportés en attente de publication (mêmes chemins que le dépôt)
//!
//! Avant chaque publication, la copie est remise exactement sur le dernier `main` de GitHub,
//! puis la branche `atelier/…` part de là. Les fichiers de l'Atelier ont des noms uniques
//! (ph-atelier-…) : ils ne peuvent pas entrer en conflit avec le travail des autres.

use crate::outils;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub const URL_DEFAUT: &str = "https://github.com/OFLIN-BJ/gunble.git";
const DOSSIERS: &[&str] = &["dist/v1", "schema", "data/phrases", "audio/phrases"];

pub fn dossier_copie(app: &AppHandle) -> PathBuf {
    app.path().app_data_dir().expect("dossier de données").join("gunble")
}

pub fn dossier_export(app: &AppHandle) -> PathBuf {
    app.path().app_data_dir().expect("dossier de données").join("export")
}

pub fn git_present() -> Option<String> {
    outils::commande("git")
        .arg("--version")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().replace("git version ", ""))
}

fn url_valide(url: &str) -> Result<String, String> {
    let u = url.trim();
    let u = if u.is_empty() { URL_DEFAUT } else { u };
    if u.starts_with("https://") || u.starts_with("git@") {
        Ok(u.to_string())
    } else {
        Err("adresse du dépôt invalide (https://… ou git@…)".into())
    }
}

/// Clone la première fois, sinon récupère le dernier `main` et s'y remet exactement.
pub fn synchroniser(app: &AppHandle, url: &str) -> Result<String, String> {
    git_present().ok_or("git n'est pas installé : https://git-scm.com/download/win")?;
    let url = url_valide(url)?;
    let copie = dossier_copie(app);
    if !copie.join(".git").is_dir() {
        let _ = fs::remove_dir_all(&copie);
        fs::create_dir_all(copie.parent().unwrap()).map_err(|e| e.to_string())?;
        let parent = copie.parent().unwrap();
        outils::git(
            parent,
            &["clone", "--depth", "1", "--filter=blob:none", "--sparse", "--branch", "main", &url, "gunble"],
        )?;
        let mut args = vec!["sparse-checkout", "set"];
        args.extend_from_slice(DOSSIERS);
        outils::git(&copie, &args)?;
    } else {
        // l'adresse a pu changer dans les réglages
        outils::git(&copie, &["remote", "set-url", "origin", &url])?;
        outils::git(&copie, &["fetch", "--depth", "1", "origin", "main"])?;
        outils::git(&copie, &["checkout", "-q", "-B", "main", "origin/main"])?;
        outils::git(&copie, &["reset", "-q", "--hard", "origin/main"])?;
        outils::git(&copie, &["clean", "-q", "-fd"])?;
    }
    outils::git(&copie, &["log", "-1", "--format=%h · %cd", "--date=format:%d/%m %H:%M"])
}

/// Noms des fichiers d'un dossier du dépôt gunble (dernier main synchronisé), sans les télécharger :
/// sert à ne jamais réutiliser l'identifiant d'une entrée qui existe déjà.
pub fn noms_distants(app: &AppHandle, dossier: &str) -> Vec<String> {
    let copie = dossier_copie(app);
    if !copie.join(".git").is_dir() {
        return Vec::new();
    }
    outils::git(&copie, &["ls-tree", "--name-only", "origin/main", &format!("{dossier}/")])
        .map(|s| s.lines().filter_map(|l| l.rsplit('/').next().map(str::to_string)).collect())
        .unwrap_or_default()
}

/// Copie les fichiers exportés dans une branche partie du dernier `main`, commit et pousse.
pub fn publier(app: &AppHandle, url: &str, fichiers: &[String], message: &str, auteur: &str) -> Result<(String, Option<String>), String> {
    synchroniser(app, url)?;
    let copie = dossier_copie(app);
    let export = dossier_export(app);
    let branche = format!("atelier/{}", chrono::Local::now().format("%Y%m%d-%H%M%S"));
    outils::git(&copie, &["checkout", "-q", "-b", &branche, "origin/main"])?;

    let resultat = (|| -> Result<(), String> {
        // les dossiers de destination doivent faire partie de la copie légère
        let mut dossiers: Vec<String> = fichiers
            .iter()
            .filter_map(|f| Path::new(f).parent().map(|p| p.to_string_lossy().replace('\\', "/")))
            .collect();
        dossiers.sort();
        dossiers.dedup();
        let mut args = vec!["sparse-checkout", "add"];
        args.extend(dossiers.iter().map(String::as_str));
        outils::git(&copie, &args)?;

        for f in fichiers {
            let cible = copie.join(f);
            if let Some(p) = cible.parent() {
                fs::create_dir_all(p).map_err(|e| e.to_string())?;
            }
            fs::copy(export.join(f), &cible).map_err(|e| format!("{f} : {e}"))?;
        }
        let mut args = vec!["add", "--"];
        args.extend(fichiers.iter().map(String::as_str));
        outils::git(&copie, &args)?;

        // identité git : celle du PC si elle existe, sinon le contributeur des réglages
        let nom = outils::git(&copie, &["config", "user.name"]).unwrap_or_default();
        let nom_auteur = if auteur.trim().is_empty() { "Atelier" } else { auteur.trim() };
        let config_nom = format!("user.name={nom_auteur}");
        let config_mail = "user.email=atelier@oflin.bj".to_string();
        if nom.is_empty() {
            outils::git(&copie, &["-c", &config_nom, "-c", &config_mail, "commit", "-q", "-m", message])?;
        } else {
            outils::git(&copie, &["commit", "-q", "-m", message])?;
        }
        outils::git(&copie, &["push", "-q", "-u", "origin", &branche])?;
        Ok(())
    })();
    // quoi qu'il arrive, la copie revient sur main
    let _ = outils::git(&copie, &["checkout", "-q", "-f", "main"]);
    resultat?;

    let remote = outils::git(&copie, &["remote", "get-url", "origin"]).unwrap_or_default();
    let page = outils::url_github(&remote).map(|base| format!("{base}/compare/main...{branche}?expand=1"));
    Ok((branche, page))
}
