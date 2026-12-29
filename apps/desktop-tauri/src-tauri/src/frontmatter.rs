use crate::models::{NoteFrontmatter, SCHEMA_VERSION};
use serde_yaml::Value as YamlValue;
use std::collections::HashMap;

pub struct ParsedNoteFile {
    pub meta: NoteFrontmatter,
    pub body: String,
    pub extra_frontmatter: HashMap<String, serde_json::Value>,
}

pub fn derive_title_from_body(body: &str) -> String {
    for line in body.split('\n') {
        let trimmed = line.trim().trim_end_matches('\r');
        if trimmed.is_empty() {
            continue;
        }
        let stripped = trimmed.trim_start_matches('#');
        let title = if stripped.len() < trimmed.len()
            && stripped.starts_with(char::is_whitespace)
        {
            stripped.trim()
        } else {
            trimmed
        };
        if !title.is_empty() {
            return title.chars().take(80).collect();
        }
    }
    String::new()
}

fn split_frontmatter(raw: &str) -> (Option<&str>, &str) {
    let normalized = if raw.starts_with("---\r\n") {
        (5usize, "\r\n---\r\n", "\r\n---")
    } else if raw.starts_with("---\n") {
        (4usize, "\n---\n", "\n---")
    } else {
        return (None, raw);
    };

    let rest = &raw[normalized.0..];
    if rest.starts_with("---\n") {
        return (Some(""), &rest[4..]);
    }
    if rest.starts_with("---\r\n") {
        return (Some(""), &rest[5..]);
    }
    if let Some(idx) = rest.find(normalized.1) {
        let yaml = &rest[..idx];
        let body = &rest[idx + normalized.1.len()..];
        return (Some(yaml), body);
    }
    if let Some(idx) = rest.find(normalized.2) {
        let after = idx + normalized.2.len();
        if after == rest.len() {
            return (Some(&rest[..idx]), "");
        }
    }
    (None, raw)
}

#[allow(dead_code)]
pub fn extract_explicit_note_id(raw: &str) -> Option<String> {
    let (yaml_opt, _) = split_frontmatter(raw);
    let yaml_str = yaml_opt?;
    let val: YamlValue = serde_yaml::from_str(yaml_str).ok()?;
    let map = val.as_mapping()?;
    let id = map.get(YamlValue::String("id".to_string()))?.as_str()?;
    let trimmed = id.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub fn parse_note_file(raw: &str, default_id: Option<&str>, default_title: Option<&str>) -> ParsedNoteFile {
    let (yaml_opt, body_slice) = split_frontmatter(raw);
    let body = body_slice.to_string();
    let fallback_now = chrono::Utc::now().to_rfc3339();

    let mut id: Option<String> = None;
    let mut title: Option<String> = None;
    let mut created_at: Option<String> = None;
    let mut updated_at: Option<String> = None;
    let mut pinned = false;
    let mut schema_version = SCHEMA_VERSION;
    let mut extra_frontmatter = HashMap::new();

    if let Some(yaml_str) = yaml_opt {
        if let Ok(YamlValue::Mapping(map)) = serde_yaml::from_str::<YamlValue>(yaml_str) {
            for (k, v) in map {
                let Some(key) = k.as_str() else { continue };
                match key {
                    "id" => {
                        if let Some(s) = v.as_str() {
                            let t = s.trim();
                            if !t.is_empty() {
                                id = Some(t.to_string());
                            }
                        }
                    }
                    "title" => {
                        if let Some(s) = v.as_str() {
                            title = Some(s.to_string());
                        } else if !v.is_null() {
                            if let Ok(json_v) = serde_json::to_value(&v) {
                                title = Some(json_v.to_string().trim_matches('"').to_string());
                            }
                        }
                    }
                    "createdAt" => {
                        if let Some(s) = v.as_str() {
                            let t = s.trim();
                            if !t.is_empty() {
                                created_at = Some(t.to_string());
                            }
                        }
                    }
                    "updatedAt" => {
                        if let Some(s) = v.as_str() {
                            let t = s.trim();
                            if !t.is_empty() {
                                updated_at = Some(t.to_string());
                            }
                        }
                    }
                    "pinned" => {
                        if let Some(b) = v.as_bool() {
                            pinned = b;
                        }
                    }
                    "schemaVersion" => {
                        if let Some(n) = v.as_u64() {
                            if n > 0 {
                                schema_version = n as u32;
                            }
                        }
                    }
                    other => {
                        if !v.is_null() {
                            if let Ok(json_v) = serde_json::to_value(&v) {
                                extra_frontmatter.insert(other.to_string(), json_v);
                            }
                        }
                    }
                }
            }
        }
    }

    let resolved_created = created_at.unwrap_or(fallback_now);
    let resolved_updated = updated_at.unwrap_or_else(|| resolved_created.clone());
    let resolved_title = title
        .unwrap_or_else(|| {
            let derived = derive_title_from_body(&body);
            if derived.is_empty() {
                default_title.unwrap_or("").to_string()
            } else {
                derived
            }
        });
    let resolved_id = id
        .or_else(|| default_id.map(|s| s.to_string()))
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    ParsedNoteFile {
        meta: NoteFrontmatter {
            id: resolved_id,
            title: resolved_title,
            created_at: resolved_created,
            updated_at: resolved_updated,
            pinned,
            schema_version,
        },
        body,
        extra_frontmatter,
    }
}

pub fn serialize_note_file(
    meta: &NoteFrontmatter,
    body: &str,
    extra_frontmatter: &HashMap<String, serde_json::Value>,
) -> String {
    let mut map = serde_yaml::Mapping::new();
    for (k, v) in extra_frontmatter {
        if let Ok(yv) = serde_yaml::to_value(v) {
            map.insert(YamlValue::String(k.clone()), yv);
        }
    }
    map.insert(
        YamlValue::String("id".to_string()),
        YamlValue::String(meta.id.clone()),
    );
    map.insert(
        YamlValue::String("title".to_string()),
        YamlValue::String(meta.title.clone()),
    );
    map.insert(
        YamlValue::String("createdAt".to_string()),
        YamlValue::String(meta.created_at.clone()),
    );
    map.insert(
        YamlValue::String("updatedAt".to_string()),
        YamlValue::String(meta.updated_at.clone()),
    );
    map.insert(
        YamlValue::String("pinned".to_string()),
        YamlValue::Bool(meta.pinned),
    );
    map.insert(
        YamlValue::String("schemaVersion".to_string()),
        YamlValue::Number(meta.schema_version.into()),
    );

    let yaml = serde_yaml::to_string(&map).unwrap_or_default();
    format!("---\n{yaml}---\n{body}")
}
