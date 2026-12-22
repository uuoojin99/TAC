//! Command history (encrypted, needs the unlocked vault) and snippets.

use std::sync::Arc;

use tauri::State;

use crate::error::{AppError, ErrorCode};
use crate::session::history::{check_scope, HistoryEntry, HistoryStore};
use crate::session::snippets::{Snippet, SnippetError, SnippetInput, SnippetStore};

pub type SharedHistory = Arc<HistoryStore>;
pub type SharedSnippets = Arc<SnippetStore>;

const MAX_RESULTS: u32 = 500;

impl From<SnippetError> for AppError {
    fn from(e: SnippetError) -> Self {
        match e {
            SnippetError::Invalid(f) => Self::with_detail(ErrorCode::InvalidInput, f),
            SnippetError::NotFound => Self::new(ErrorCode::NotFound),
            SnippetError::Io(d) => Self::with_detail(ErrorCode::StoreFailed, d),
        }
    }
}

fn scope(s: &str) -> Result<&str, AppError> {
    if check_scope(s) {
        Ok(s)
    } else {
        Err(AppError::with_detail(ErrorCode::InvalidInput, "scope"))
    }
}

/// Runs a history call off the async runtime (it encrypts and writes a file).
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::with_detail(ErrorCode::Io, e.to_string()))?
}

/// Records a command. The command text is not logged. `false` when the
/// vault is locked (nothing is kept).
#[tauri::command]
pub async fn history_add(
    history: State<'_, SharedHistory>,
    scope: String,
    command: String,
) -> Result<bool, AppError> {
    self::scope(&scope)?;
    let h = history.inner().clone();
    blocking(move || Ok(h.add(&scope, &command)?)).await
}

#[tauri::command]
pub async fn history_search(
    history: State<'_, SharedHistory>,
    scope: Option<String>,
    query: String,
    limit: u32,
) -> Result<Vec<HistoryEntry>, AppError> {
    if let Some(s) = &scope {
        self::scope(s)?;
    }
    if query.len() > 1024 {
        return Err(AppError::with_detail(ErrorCode::InvalidInput, "query"));
    }
    let h = history.inner().clone();
    let limit = limit.min(MAX_RESULTS) as usize;
    blocking(move || Ok(h.search(scope.as_deref(), &query, limit)?)).await
}

/// The newest command starting with `prefix`, for inline suggestions.
/// `None` while the vault is locked.
#[tauri::command]
pub async fn history_suggest(
    history: State<'_, SharedHistory>,
    scope: String,
    prefix: String,
) -> Result<Option<String>, AppError> {
    self::scope(&scope)?;
    if prefix.len() > 4096 {
        return Ok(None);
    }
    let h = history.inner().clone();
    blocking(move || Ok(h.suggest(&scope, &prefix).unwrap_or(None))).await
}

#[tauri::command]
pub async fn history_remove(
    history: State<'_, SharedHistory>,
    scope: String,
    command: String,
) -> Result<(), AppError> {
    self::scope(&scope)?;
    let h = history.inner().clone();
    blocking(move || Ok(h.remove(&scope, &command)?)).await
}

#[tauri::command]
pub async fn history_clear(
    history: State<'_, SharedHistory>,
    scope: Option<String>,
) -> Result<(), AppError> {
    if let Some(s) = &scope {
        self::scope(s)?;
    }
    let h = history.inner().clone();
    blocking(move || Ok(h.clear(scope.as_deref())?)).await
}

#[tauri::command]
pub async fn snippets_list(snippets: State<'_, SharedSnippets>) -> Result<Vec<Snippet>, AppError> {
    Ok(snippets.list())
}

#[tauri::command]
pub async fn snippet_save(
    snippets: State<'_, SharedSnippets>,
    snippet: SnippetInput,
) -> Result<Snippet, AppError> {
    Ok(snippets.save(snippet)?)
}

#[tauri::command]
pub async fn snippet_delete(
    snippets: State<'_, SharedSnippets>,
    id: String,
) -> Result<(), AppError> {
    Ok(snippets.delete(&id)?)
}
