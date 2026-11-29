//! Shared links (`bezier://open#join=…` or `#view=…`) from the page on bezier-cad.xyz.
//!
//! The system hands them over on a click: on a Mac as `RunEvent::Opened`, on Windows and Linux to
//! the running window through the single-instance plugin, or as the arguments of a fresh start.
//! Only the exact form is passed on, as a string the page parses again (`IncomingLink.tsx`);
//! nothing in a link is run, opened or read as a path.

use std::sync::Mutex;

use tauri::{AppHandle, Manager};

/// Links that came before the page could take them; handed over when it has loaded.
#[derive(Default)]
pub struct Waiting(pub Mutex<Vec<String>>);

/// Whether `text` is a shared link as Bezier writes them, and short enough to be one.
pub fn is_link(text: &str) -> bool {
    let Some(rest) = text.strip_prefix("bezier://open") else {
        return false;
    };
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    rest.starts_with('#')
        && text.len() <= 400
        && (rest.contains("join=") || rest.contains("view="))
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "#&=._-:/%".contains(c))
}

/// Gives a link to the page, or keeps it until the page has loaded.
pub fn hand(app: &AppHandle, text: &str) {
    if !is_link(text) {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        if let Some(waiting) = app.try_state::<Waiting>() {
            waiting
                .0
                .lock()
                .map(|mut list| list.push(text.to_owned()))
                .ok();
        }
        return;
    };
    // The characters are checked above, so the quoted string cannot end early.
    let _ = window.eval(format!(
        "(window.__bezierReceiveLink ?? ((l) => (window.__bezierLinks ||= []).push(l)))('{text}');"
    ));
    let _ = window.set_focus();
}

/// Hands over everything that waited, once the page has loaded.
pub fn hand_waiting(app: &AppHandle) {
    let links = app
        .try_state::<Waiting>()
        .and_then(|waiting| {
            waiting
                .0
                .lock()
                .ok()
                .map(|mut list| std::mem::take(&mut *list))
        })
        .unwrap_or_default();
    for link in links {
        hand(app, &link);
    }
}

/// Links among the arguments of a start (Windows and Linux).
pub fn from_args<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter().filter(|arg| is_link(arg)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_shared_links_pass() {
        assert!(is_link(
            "bezier://open#join=0123abcd.secret-_x&s=sync.bezier-cad.xyz&p=p-1"
        ));
        assert!(is_link(
            "bezier://open/#view=0123.abc&s=http://10.0.0.5:8787"
        ));
        assert!(!is_link("bezier://open#nothing"));
        assert!(!is_link("bezier://evil#join=x"));
        assert!(!is_link("https://bezier-cad.xyz/open/#join=x"));
        assert!(!is_link("bezier://open#join=x');alert(1);//"));
        assert!(!is_link("bezier://open#join=x\"><script>"));
        assert!(!is_link(&format!("bezier://open#join={}", "a".repeat(500))));
    }
}
