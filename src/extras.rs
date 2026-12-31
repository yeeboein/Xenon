//! Account, projects, the local plugin folder and updates.
use crate::project::run;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const REPO: &str = "https://github.com/yeeboein/Xenon.git";

/// The guide every session is given, so questions about Xenon get real answers.
pub fn guide(plugins: &Path) -> String {
    include_str!("../assets/guide.md").replace("{PLUGINS}", &plugins.to_string_lossy()).replace("{SKILLS}", &crate::skills::dir().to_string_lossy())
}

pub fn ensure_marketplace(plugins: &Path) {
    let file = plugins.join(".claude-plugin/marketplace.json");
    if file.exists() { return; }
    if fs::create_dir_all(plugins.join(".claude-plugin")).is_ok() {
        let _ = fs::write(file, "{\n  \"name\": \"xenon-local\",\n  \"owner\": { \"name\": \"Xenon\" },\n  \"plugins\": []\n}\n");
    }
}

pub fn image_url(file: &Path) -> Option<String> {
    let bytes = fs::metadata(file).ok().filter(|m| m.is_file() && m.len() < 12_000_000).and_then(|_| fs::read(file).ok())?;
    let svg = file.extension().is_some_and(|e| e.eq_ignore_ascii_case("svg"));
    let kind = match bytes.get(..4)? {
        // Scripts and outside links in an SVG do nothing when it is shown as a picture.
        _ if svg && String::from_utf8_lossy(&bytes[..bytes.len().min(2000)]).contains("<svg") => "svg+xml",
        [0x89, b'P', b'N', b'G'] => "png",
        [0xff, 0xd8, ..] => "jpeg",
        [b'G', b'I', b'F', _] => "gif",
        [b'R', b'I', b'F', b'F'] => "webp",
        _ => return None,
    };
    Some(format!("data:image/{kind};base64,{}", STANDARD.encode(bytes)))
}

/// Where a path written in a reply points: absolute, under home, or in the session's folder.
pub fn image_path(cwd: &Path, path: &str) -> PathBuf {
    let path = path.strip_prefix("file://").unwrap_or(path);
    match path.strip_prefix("~/") {
        Some(rest) => crate::home().join(rest),
        None => cwd.join(path),
    }
}

/// The picture set for this Linux account, else the GitHub one if `gh` is signed in.
fn avatar(cache: &Path) -> Option<String> {
    let user = std::env::var("USER").unwrap_or_default();
    [crate::home().join(".face"), crate::home().join(".face.icon"), Path::new("/var/lib/AccountsService/icons").join(user)]
        .iter().find_map(|f| image_url(f))
        .or_else(|| {
            let file = cache.join("avatar");
            if !file.exists() {
                let url = run("gh", &["api", "user", "--jq", ".avatar_url"], &crate::home(), &[], None);
                if url.ok && url.out.trim().starts_with("https://") {
                    let _ = fs::create_dir_all(cache);
                    run("curl", &["-fsSL", "--max-time", "10", "-o", &file.to_string_lossy(), "--", url.out.trim()], cache, &[], None);
                }
            }
            image_url(&file)
        })
}

/// Who is signed in, according to the command line tool.
pub fn account(bin: &str, cache: &Path) -> Value {
    let status = run(bin, &["auth", "status"], &crate::home(), &[], None);
    let Ok(mut info) = serde_json::from_str::<Value>(&status.out) else {
        // Could not tell: do not lock the user out of an older or unusual install.
        let missing = !status.ok && status.err.contains("No such file");
        return json!({ "loggedIn": !missing, "missing": missing });
    };
    let file = std::env::var_os("CLAUDE_CONFIG_DIR").map(|d| PathBuf::from(d).join(".claude.json")).unwrap_or_else(|| crate::home().join(".claude.json"));
    let saved: Value = fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let who = &saved["oauthAccount"];
    let email = info["email"].as_str().or(who["emailAddress"].as_str()).unwrap_or("").to_string();
    let name = who["displayName"].as_str().filter(|n| !n.is_empty()).map(str::to_string)
        .or_else(|| email.split('@').next().filter(|n| !n.is_empty()).map(str::to_string))
        .or_else(|| std::env::var("USER").ok())
        .unwrap_or_else(|| "You".into());
    info["name"] = json!(name);
    info["email"] = json!(email);
    if info["loggedIn"] == true { info["avatar"] = json!(avatar(cache)); }
    info
}

fn safe_name(name: &str) -> Result<String, String> {
    let n: String = name.trim().chars().map(|c| if c.is_alphanumeric() || "-_.".contains(c) { c } else { '-' }).collect();
    let n = n.trim_matches(['-', '.']).to_string();
    if n.is_empty() { Err("Give the project a name".into()) } else { Ok(n) }
}

fn projects() -> PathBuf { crate::home().join("Xenon Projects") }

/// An empty folder with git ready, for starting from scratch.
pub fn new_project(name: &str) -> Result<PathBuf, String> {
    let dir = projects().join(safe_name(name)?);
    if dir.exists() { return Err(format!("{} already exists", dir.display())); }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    run("git", &["init", "-q"], &dir, &[], None);
    Ok(dir)
}

/// Accept `owner/repo` or an https or ssh address, and nothing git would run as a command.
pub fn clone_url(source: &str) -> Result<String, String> {
    let s = source.trim().trim_end_matches('/');
    let plain = |p: &str| !p.is_empty() && !p.starts_with(['-', '.']) && p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if ["https://", "ssh://", "git@"].iter().any(|p| s.starts_with(p)) && !s.contains(char::is_whitespace) { return Ok(s.to_string()); }
    match s.split_once('/') {
        Some((owner, repo)) if plain(owner) && plain(repo) => Ok(format!("https://github.com/{owner}/{repo}.git")),
        _ => Err("Use owner/repo or a git address".into()),
    }
}

pub fn clone(source: &str) -> Result<PathBuf, String> {
    let url = clone_url(source)?;
    let name = safe_name(url.rsplit(['/', ':']).next().unwrap_or("").trim_end_matches(".git"))?;
    let dir = projects().join(name);
    if dir.join(".git").exists() { return Ok(dir); }
    fs::create_dir_all(projects()).map_err(|e| e.to_string())?;
    let r = run("git", &["clone", "--", &url, &dir.to_string_lossy()], &projects(), &[("GIT_TERMINAL_PROMPT", Path::new("0"))], None);
    if r.ok { Ok(dir) } else { Err(r.err.trim().chars().take(400).collect()) }
}

pub fn repos() -> Vec<String> {
    let r = run("gh", &["repo", "list", "--limit", "50", "--json", "nameWithOwner", "--jq", ".[].nameWithOwner"], &crate::home(), &[], None);
    if r.ok { r.out.lines().map(str::to_string).collect() } else { Vec::new() }
}

/// Current branch and the other local ones, or null outside a repository.
pub fn branches(cwd: &Path) -> Value {
    let head = run("git", &["branch", "--show-current"], cwd, &[], None);
    if !head.ok { return Value::Null; }
    let all = run("git", &["for-each-ref", "--format=%(refname:short)", "refs/heads"], cwd, &[], None);
    json!({ "current": head.out.trim(), "all": all.out.lines().collect::<Vec<_>>() })
}

pub fn switch_branch(cwd: &Path, name: &str) -> Result<(), String> {
    if name.starts_with('-') { return Err("bad branch".into()); }
    let r = run("git", &["switch", name], cwd, &[], None);
    if r.ok { Ok(()) } else { Err(r.err.trim().to_string()) }
}

/// Whether the published version differs from the one that was built.
pub fn update_available() -> bool {
    let built = env!("XENON_COMMIT");
    if built.is_empty() { return false; }
    let r = run("git", &["ls-remote", REPO, "refs/heads/main"], &crate::home(), &[("GIT_TERMINAL_PROMPT", Path::new("0"))], None);
    r.ok && r.out.split_whitespace().next().is_some_and(|latest| latest != built)
}

/// Shell script that rebuilds and installs the latest version in the terminal panel.
pub fn update_script() -> String {
    format!(r#"set -e
dir="${{XDG_CACHE_HOME:-$HOME/.cache}}/xenon-update"
if [ -d "$dir/.git" ]; then git -C "$dir" fetch origin && git -C "$dir" reset --hard origin/main; else rm -rf "$dir"; git clone {REPO} "$dir"; fi
# Use the ready-made package when it was built from the newest code.
base="${{XENON_DOWNLOADS:-https://github.com/yeeboein/Xenon/releases/download/latest}}"
get="$(mktemp -d)"
if [ "$(uname -m)" = x86_64 ] && built="$(curl -fsSL "$base/commit.txt")" && [ "$built" = "$(git -C "$dir" rev-parse HEAD)" ] \
  && curl -fL --progress-bar -o "$get/xenon-x86_64.pkg.tar.zst" "$base/xenon-x86_64.pkg.tar.zst" && curl -fsSL -o "$get/SHA256SUMS" "$base/SHA256SUMS" \
  && (cd "$get" && sha256sum --ignore-missing -c SHA256SUMS); then
  sudo pacman -U "$get/xenon-x86_64.pkg.tar.zst"
else
  echo 'No ready-made package for this version yet, so building it here.'
  cd "$dir/packaging"
  makepkg -sif
fi
printf '\nUpdated. Quit Xenon from the tray icon (or close it) and open it again.\n'"#)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_script_is_valid_shell() {
        let out = std::process::Command::new("bash").args(["-n", "-c", &update_script()]).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn clone_addresses_and_names() {
        assert_eq!(clone_url("yeeboein/Xenon").unwrap(), "https://github.com/yeeboein/Xenon.git");
        assert!(clone_url("git@github.com:a/b.git").is_ok());
        for bad in ["--upload-pack=x/y", "ext::sh -c id", "../x", "a b/c", "file:///etc"] { assert!(clone_url(bad).is_err(), "{bad}"); }
        assert_eq!(safe_name("../My app!").unwrap(), "My-app");
        assert!(safe_name("..").is_err());
    }

    #[test]
    fn images_are_recognised_by_content() {
        let dir = std::env::temp_dir().join(format!("xenon-image-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.png"), [0x89, b'P', b'N', b'G', 1]).unwrap();
        fs::write(dir.join("b.svg"), "<svg xmlns='x'/>").unwrap();
        fs::write(dir.join("secret.png"), "password").unwrap();
        assert!(image_url(&image_path(&dir, "a.png")).unwrap().starts_with("data:image/png"));
        assert!(image_url(&image_path(&dir, "b.svg")).unwrap().starts_with("data:image/svg+xml"));
        assert!(image_url(&image_path(&dir, "secret.png")).is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn guide_names_the_plugin_folder() {
        let text = guide(Path::new("/x/plugins"));
        assert!(text.contains("/x/plugins/<name>") && !text.contains("{PLUGINS}"));
    }
}
