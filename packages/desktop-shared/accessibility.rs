#[tauri::command]
pub(super) fn accessibility_announce(window: tauri::WebviewWindow, text: Option<String>) -> bool {
    #[cfg(target_os = "linux")]
    {
        // Wry dispatches Linux IPC from WebKitGTK's UI callbacks.
        gtk::is_initialized_main_thread() && announce(window, text.as_deref())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, text);
        false
    }
}

#[cfg(target_os = "linux")]
fn announce(window: tauri::WebviewWindow, text: Option<&str>) -> bool {
    use gtk::glib::subclass::SignalId;
    use gtk::prelude::*;

    let Ok(gtk_window) = window.gtk_window() else {
        return false;
    };
    if text.is_some_and(|text| {
        !gtk_window.is_active() || text.trim().is_empty() || text.contains('\0')
    }) {
        return false;
    }
    let Some(accessible) = gtk_window.accessible() else {
        return false;
    };
    if let Some(signal) = SignalId::lookup("notification", accessible.type_()) {
        if let Some(text) = text {
            accessible.emit::<()>(signal, &[&text, &gtk::atk::ffi::ATK_LIVE_POLITE]);
        }
        return true;
    }

    let Ok(container) = window.default_vbox() else {
        return false;
    };
    announce_legacy(&container, text)
}

#[cfg(target_os = "linux")]
fn announce_legacy(container: &gtk::Box, text: Option<&str>) -> bool {
    use gtk::{atk, prelude::*};

    const WIDGET_NAME: &str = "zerith-accessible-notification";
    let Some(text) = text else {
        return true;
    };
    let widget = container
        .children()
        .into_iter()
        .find(|child| child.widget_name() == WIDGET_NAME)
        .unwrap_or_else(|| {
            let notification = gtk::Box::new(gtk::Orientation::Vertical, 0);
            notification.set_widget_name(WIDGET_NAME);
            notification.connect_unmap(|widget| {
                if let Some(accessible) = widget.accessible() {
                    accessible.set_role(atk::Role::Panel);
                    accessible.set_name("");
                }
            });
            container.pack_end(&notification, false, false, 0);
            notification.show();
            notification.upcast()
        });
    let Some(accessible) = widget.accessible() else {
        return false;
    };

    // Older Orca listens for a showing notification object, without moving focus.
    accessible.set_role(atk::Role::Notification);
    accessible.set_name(text);
    accessible.notify_state_change(atk::ffi::ATK_STATE_SHOWING as atk::State, true);
    true
}
