//! In the embedded browser editor, a Ctrl shortcut can arrive with printable
//! text. Iced inserts that text into a focused TextInput, then the editor's
//! global key handler performs the shortcut as well. Let the latter handle
//! only the drawing's save and history shortcuts, without editing the draft.

fn drawing_shortcut(key: &str, text: &str, ctrl: bool, shift: bool, alt: bool, logo: bool) -> bool {
    ctrl && !alt
        && !logo
        && text.eq_ignore_ascii_case(key)
        && (key.eq_ignore_ascii_case("z")
            || key.eq_ignore_ascii_case("s")
            || (!shift && key.eq_ignore_ascii_case("y")))
}

#[cfg(target_arch = "wasm32")]
pub(super) use field::workspace_input;

#[cfg(target_arch = "wasm32")]
mod field {
    use super::drawing_shortcut;
    use crate::app::Message;
    use iced::advanced::layout::{self, Layout};
    use iced::advanced::widget::{tree, Operation, Tree, Widget};
    use iced::advanced::{mouse, renderer, Shell};
    use iced::keyboard::{self, Key};
    use iced::{Element, Event, Length, Rectangle, Renderer, Size, Theme};

    pub(in crate::ui::command_line) fn workspace_input<'a>(
        input: iced::widget::TextInput<'a, Message>,
    ) -> Element<'a, Message> {
        if crate::io::host_bridge::is_workspace_mode() {
            Element::new(CommandField(input.into()))
        } else {
            input.into()
        }
    }

    // Forward the original widget tree and focus operations, including the
    // command input ID. No separate copy of the cursor or draft is kept.
    struct CommandField<'a>(Element<'a, Message>);

    impl Widget<Message, Theme, Renderer> for CommandField<'_> {
        fn update(
            &mut self,
            tree: &mut Tree,
            event: &Event,
            layout: Layout<'_>,
            cursor: mouse::Cursor,
            renderer: &Renderer,
            shell: &mut Shell<'_, Message>,
            viewport: &Rectangle,
        ) {
            if let Event::Keyboard(keyboard::Event::KeyPressed {
                key: Key::Character(key),
                text: Some(text),
                modifiers,
                ..
            }) = event
            {
                if drawing_shortcut(
                    key,
                    text,
                    modifiers.control(),
                    modifiers.shift(),
                    modifiers.alt(),
                    modifiers.logo(),
                ) {
                    // Do not capture the event. The existing shortcut
                    // subscription receives and dispatches it once.
                    return;
                }
            }
            self.0
                .as_widget_mut()
                .update(tree, event, layout, cursor, renderer, shell, viewport);
        }

        fn tag(&self) -> tree::Tag {
            self.0.as_widget().tag()
        }

        fn state(&self) -> tree::State {
            self.0.as_widget().state()
        }

        fn diff(&mut self, tree: &mut Tree) {
            self.0.as_widget_mut().diff(tree);
        }

        fn size(&self) -> Size<Length> {
            self.0.as_widget().size()
        }

        fn layout(
            &mut self,
            tree: &mut Tree,
            renderer: &Renderer,
            limits: &layout::Limits,
        ) -> layout::Node {
            self.0.as_widget_mut().layout(tree, renderer, limits)
        }

        fn operate(
            &mut self,
            tree: &mut Tree,
            layout: Layout<'_>,
            renderer: &Renderer,
            operation: &mut dyn Operation,
        ) {
            self.0
                .as_widget_mut()
                .operate(tree, layout, renderer, operation);
        }

        fn draw(
            &self,
            tree: &Tree,
            renderer: &mut Renderer,
            theme: &Theme,
            style: &renderer::Style,
            layout: Layout<'_>,
            cursor: mouse::Cursor,
            viewport: &Rectangle,
        ) {
            self.0
                .as_widget()
                .draw(tree, renderer, theme, style, layout, cursor, viewport);
        }

        fn mouse_interaction(
            &self,
            tree: &Tree,
            layout: Layout<'_>,
            cursor: mouse::Cursor,
            viewport: &Rectangle,
            renderer: &Renderer,
        ) -> mouse::Interaction {
            self.0
                .as_widget()
                .mouse_interaction(tree, layout, cursor, viewport, renderer)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::drawing_shortcut;

    #[test]
    fn undo_redo_and_save_leave_no_printable_text() {
        for key in ["z", "y", "s", "Z", "Y", "S"] {
            assert!(drawing_shortcut(key, key, true, false, false, false));
        }
        for key in ["z", "s"] {
            assert!(drawing_shortcut(
                key,
                &key.to_uppercase(),
                true,
                true,
                false,
                false
            ));
        }
    }

    #[test]
    fn typing_clipboard_and_other_chords_stay_in_the_input() {
        for key in ["z", "y", "s", "S"] {
            assert!(!drawing_shortcut(key, key, false, false, false, false));
            assert!(!drawing_shortcut(key, key, false, true, false, false));
            assert!(!drawing_shortcut(key, key, true, false, true, false));
            assert!(!drawing_shortcut(key, key, true, false, false, true));
        }
        for key in ["a", "c", "v", "x", "n", "p", "o", "1"] {
            assert!(!drawing_shortcut(key, key, true, false, false, false));
        }
        assert!(!drawing_shortcut("y", "Y", true, true, false, false));
        assert!(!drawing_shortcut("z", "ž", true, false, false, false));
        assert!(!drawing_shortcut("z", "", true, false, false, false));
    }
}
