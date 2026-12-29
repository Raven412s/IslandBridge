use std::collections::HashSet;

fn is_illegal_char(c: char) -> bool {
    matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') || (c as u32) <= 0x1f
}

fn is_windows_reserved_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "con"
            | "prn"
            | "aux"
            | "nul"
            | "com1"
            | "com2"
            | "com3"
            | "com4"
            | "com5"
            | "com6"
            | "com7"
            | "com8"
            | "com9"
            | "lpt1"
            | "lpt2"
            | "lpt3"
            | "lpt4"
            | "lpt5"
            | "lpt6"
            | "lpt7"
            | "lpt8"
            | "lpt9"
    )
}

pub fn sanitize_relative_path(input: &str) -> Result<String, String> {
    if input.is_empty() {
        return Err("Relative path must be a non-empty string".to_string());
    }
    if input.chars().any(is_illegal_char) {
        return Err(format!("Relative path contains illegal characters: {input}"));
    }
    if input.starts_with('/') || input.starts_with('\\') {
        return Err(format!("Absolute paths are not allowed: {input}"));
    }
    let bytes = input.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(format!("Drive-prefixed paths are not allowed: {input}"));
    }

    let normalized = input.replace('\\', "/");
    let segments: Vec<&str> = normalized.split('/').collect();

    for segment in &segments {
        if segment.is_empty() || *segment == "." || *segment == ".." {
            return Err(format!("Invalid path segment \"{segment}\" in: {input}"));
        }
        if segment.ends_with('.') || segment.ends_with(' ') {
            return Err(format!(
                "Segment cannot end with a dot or space: \"{segment}\""
            ));
        }
        if let Some(last_dot) = segment.rfind('.') {
            if last_dot > 0 && segment[..last_dot].ends_with(' ') {
                return Err(format!(
                    "Segment stem cannot end with a space: \"{segment}\""
                ));
            }
        }
        let stem = match segment.find('.') {
            Some(idx) => &segment[..idx],
            None => segment,
        };
        if is_windows_reserved_name(stem.trim_end()) {
            return Err(format!(
                "Windows reserved device name is not allowed: \"{segment}\""
            ));
        }
    }

    Ok(segments.join("/"))
}

pub fn to_windows_relative_path(sanitized_rel: &str) -> Result<String, String> {
    Ok(sanitize_relative_path(sanitized_rel)?.replace('/', "\\"))
}

pub fn detect_case_collision(paths: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut collisions = Vec::new();
    for entry in paths {
        let key = entry.to_lowercase();
        if !seen.insert(key) {
            collisions.push(entry.clone());
        }
    }
    collisions
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_valid_paths_and_rejects_traversal_and_reserved() {
        assert_eq!(
            sanitize_relative_path("Trips\\2026/beach.mp4").unwrap(),
            "Trips/2026/beach.mp4"
        );
        assert!(sanitize_relative_path("../secret.txt").is_err());
        assert!(sanitize_relative_path("C:\\Windows\\system32").is_err());
        assert!(sanitize_relative_path("CON .a.txt").is_err());
        assert!(sanitize_relative_path("nul   .tar.gz").is_err());
        assert!(sanitize_relative_path("dir/name .txt").is_err());
        assert!(sanitize_relative_path("dir/file.").is_err());
    }

    #[test]
    fn detects_case_collisions() {
        let paths = vec!["Trips/A.jpg".to_string(), "trips/a.jpg".to_string()];
        assert_eq!(detect_case_collision(&paths), vec!["trips/a.jpg"]);
    }
}
