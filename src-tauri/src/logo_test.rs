#[test]
fn logo_modes_use_the_same_valid_light_rgba_asset() {
    let light = super::app_logo("light").unwrap();
    let dark = super::app_logo("dark").unwrap();
    for icon in [&light, &dark] {
        assert_eq!((icon.width(), icon.height()), (128, 128));
        assert_eq!(icon.rgba().len(), 128 * 128 * 4);
        assert_eq!(icon.rgba()[3], 0, "SVG canvas keeps its transparent background");
        assert!(icon.rgba().chunks_exact(4).any(|pixel| pixel[3] == 255));
        assert!(icon.rgba().chunks_exact(4).any(|pixel| pixel[3] > 0 && pixel[3] < 255));
    }
    assert_eq!(light.rgba(), dark.rgba(), "all themes use the approved light logo");
    assert!(super::app_logo("unknown").is_err());
}

#[test]
fn tray_uses_a_fine_frame_and_solid_dw_with_transparent_outer_corners() {
    let icon = super::tray_logo();
    assert_eq!((icon.width(), icon.height()), (32, 32));
    assert_eq!(icon.rgba().len(), 32 * 32 * 4);
    assert_eq!(icon.rgba()[3], 0);
    let pixels: Vec<_> = icon.rgba().chunks_exact(4).collect();
    assert!(pixels.iter().any(|pixel| pixel[3] == 255));
    assert!(pixels.iter().any(|pixel| pixel[3] > 0 && pixel[3] < 255));
    let pixel = |x: usize, y: usize| &icon.rgba()[(y * 32 + x) * 4..(y * 32 + x) * 4 + 4];
    for (x, y) in [(0, 0), (31, 0), (0, 31), (31, 31)] {
        assert_eq!(pixel(x, y)[3], 0, "outside rounded frame stays transparent");
    }
    assert_eq!(pixel(4, 16), [232, 234, 237, 255], "opaque gray background separates frame from D/W");
    assert_eq!(pixel(9, 16), [38, 40, 37, 255], "D/W uses solid brand ink");
    assert!(pixel(1, 16)[3] > 0 && pixel(1, 16)[0] < 120, "fine frame remains visible");
}

#[test]
fn windows_ico_contains_native_small_and_taskbar_png_frames() {
    let ico: &[u8] = include_bytes!("../icons/icon.ico");
    assert!(ico.len() > 6);
    let count = u16::from_le_bytes([ico[4], ico[5]]) as usize;
    let mut png_sizes = Vec::with_capacity(count);
    for idx in 0..count {
        let entry = 6 + idx * 16;
        let w = if ico[entry] == 0 { 256 } else { ico[entry] as u32 };
        let h = if ico[entry + 1] == 0 { 256 } else { ico[entry + 1] as u32 };
        let data_off = u32::from_le_bytes(ico[entry + 12..entry + 16].try_into().unwrap()) as usize;
        assert_eq!(&ico[data_off..data_off + 4], b"\x89PNG", "frame {w}x{h} should be PNG");
        assert_eq!(w, h);
        png_sizes.push(w);
    }
    for required in [16, 24, 32, 48, 64, 128, 256] {
        assert!(
            png_sizes.contains(&required),
            "icon.ico must include {required}px frame for Task Manager and Taskbar"
        );
    }
}

#[test]
fn macos_icns_and_template_tray_icon_are_valid() {
    let icns: &[u8] = include_bytes!("../icons/icon.icns");
    assert!(icns.len() > 8);
    assert_eq!(&icns[..4], b"icns");
    let declared_len = u32::from_be_bytes([icns[4], icns[5], icns[6], icns[7]]) as usize;
    assert_eq!(declared_len, icns.len());

    let tray = super::tray_logo_macos();
    assert_eq!((tray.width(), tray.height()), (44, 44));
    assert_eq!(tray.rgba().len(), 44 * 44 * 4);
    assert_eq!(tray.rgba()[3], 0, "outer corner stays transparent");
    for pixel in tray.rgba().chunks_exact(4) {
        assert_eq!([pixel[0], pixel[1], pixel[2]], [0, 0, 0], "template pixels stay pure black");
    }
    assert!(tray.rgba().chunks_exact(4).any(|p| p[3] == 255));
    assert!(tray.rgba().chunks_exact(4).any(|p| p[3] > 0 && p[3] < 255));
}
