fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=objc/macos_notifications.m");
        cc::Build::new()
            .file("objc/macos_notifications.m")
            .flag("-fobjc-arc")
            .compile("czero_macos_notifications");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        println!("cargo:rustc-link-lib=framework=Cocoa");
    }

    tauri_build::build()
}
