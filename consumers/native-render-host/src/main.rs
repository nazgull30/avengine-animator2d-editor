//! Run the isolated native host and print its text evidence.
//!
//! The binary fails with a non-zero status when any measured claim does not hold
//! and prints nothing but metrics, so a shell transcript is the whole receipt.

fn main() {
    match avengine_animator_native_host::verify() {
        Ok(report) => println!("{}", report.summary()),
        Err(error) => {
            eprintln!("native host verification failed: {error}");
            std::process::exit(1);
        }
    }
}
