fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (stdout, exit_code) = avengine_animator_cli::execute(&args);
    print!("{stdout}");
    std::process::exit(exit_code);
}
