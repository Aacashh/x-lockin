use std::ffi::{CStr, CString, c_char, c_void};

#[link(name = "xlockin_native")]
extern "C" {
    fn xl_open(path: *const c_char) -> *mut c_void;
    fn xl_run(model: *mut c_void, ids: *const i64, types: *const i64,
              length: usize, result: *mut f32) -> i32;
    fn xl_close(model: *mut c_void);
    fn xl_error() -> *const c_char;
}

fn native_error() -> String {
    unsafe { CStr::from_ptr(xl_error()).to_string_lossy().into_owned() }
}

fn parse_ids(input: &str) -> Result<Vec<i64>, String> {
    input.split(',').map(|s| {
        s.parse::<i64>().ok().filter(|n| *n >= 0)
            .ok_or_else(|| format!("Invalid token ID: {s}"))
    }).collect()
}

fn pair(query: &[i64], document: &[i64]) -> Result<(Vec<i64>, Vec<i64>), String> {
    if query.is_empty() || document.is_empty() || query.len() + document.len() + 3 > 512 {
        return Err("Expected nonempty token lists totaling at most 509 IDs".into());
    }
    let mut ids = vec![101];
    ids.extend_from_slice(query);
    ids.push(102);
    let mut types = vec![0; ids.len()];
    ids.extend_from_slice(document);
    ids.push(102);
    types.resize(ids.len(), 1);
    Ok((ids, types))
}

fn run() -> Result<f32, String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() != 3 {
        return Err("Usage: xlockin-native MODEL.onnx QUERY_IDS DOCUMENT_IDS (comma-separated)".into());
    }
    let path = CString::new(args[0].as_str()).map_err(|e| e.to_string())?;
    let (ids, types) = pair(&parse_ids(&args[1])?, &parse_ids(&args[2])?)?;
    unsafe {
        let model = xl_open(path.as_ptr());
        if model.is_null() { return Err(native_error()); }
        let mut logit = 0.0;
        let status = xl_run(model, ids.as_ptr(), types.as_ptr(), ids.len(), &mut logit);
        if std::env::var_os("X_LOCKIN_PROFILE").is_some() {
            if let Ok(stat) = std::fs::read_to_string("/proc/self/status") {
                if let Some(line) = stat.lines().find(|line| line.starts_with("VmHWM:")) {
                    eprintln!("{line}");
                }
            }
        }
        let error = if status != 0 { Some(native_error()) } else { None };
        xl_close(model);
        if let Some(error) = error { return Err(error); }
        Ok(logit)
    }
}

fn main() {
    match run() {
        Ok(logit) => println!("{logit}"),
        Err(error) => { eprint!("{error}\n"); std::process::exit(1); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn packs_pair() {
        let (ids, types) = pair(&[11, 12], &[21]).unwrap();
        assert_eq!(ids, [101, 11, 12, 102, 21, 102]);
        assert_eq!(types, [0, 0, 0, 0, 1, 1]);
    }
    #[test]
    fn rejects_invalid_inputs() {
        assert!(parse_ids("1,-2").is_err());
        assert!(parse_ids("").is_err());
        assert!(pair(&[], &[1]).is_err());
        assert!(pair(&vec![1; 509], &[2]).is_err());
    }
}
