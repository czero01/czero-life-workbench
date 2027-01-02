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

    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "get_desktop_status",
                "check_shell_update",
                "install_shell_update",
                "apply_pending_kernel",
                "update_desktop_preferences",
                "pick_folder_dialog",
                "import_legacy_space",
                "open_space_dir",
            ]),
        ),
    )
    .expect("failed to run tauri-build");
}
