fn main() {
    if let Err(error) = avengine_animator_mcp::run_default() {
        eprintln!("avengine-animator-mcp: {error}");
        std::process::exit(1);
    }
}
