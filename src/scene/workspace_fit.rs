//! Follow a fitted single Model view as its WebOS window changes shape.
//! Only distance changes. Paper scale, split panes and manual views stay put.
use super::{Projection, Scene};

pub(super) struct WorkspaceFit {
    camera: u64,
    geometry: u64,
    pixels: Option<(f32, f32)>,
    minimum_distance: f32,
}

// A standard DXF VPORT has no "Zoom Extents" flag. Recognise only a
// centred view containing the complete bounds with a small border. Never
// tighten the zoom beyond the saved value, even on a much wider screen.
fn saved_fit(centered: bool, distance: f32, bare_fit: f32) -> bool {
    centered && bare_fit.is_finite() && bare_fit > 0.0
        && (bare_fit..=bare_fit * 1.05).contains(&distance)
}

impl Scene {
    pub(super) fn remember_workspace_fit(&mut self, saved_aspect: Option<f32>) {
        self.workspace_fit = None;
        if !crate::io::host_bridge::is_workspace_mode()
            || self.current_layout != "Model"
            || self.active_viewport.is_some()
            || self.model_tiles.borrow().len() != 1
        {
            return;
        }
        let camera = self.camera.borrow();
        if camera.projection != Projection::Orthographic {
            return;
        }
        let Some((min, max)) = camera.fitted_model_bounds() else { return };
        let minimum_distance = if let Some(aspect) = saved_aspect {
            if !aspect.is_finite() || aspect <= 0.0 || min == max {
                return;
            }
            let mut bare = camera.clone();
            bare.fit_to_bounds_f64(min, max, aspect);
            if !saved_fit(bare.target == camera.target, camera.distance, bare.distance) {
                return;
            }
            camera.distance
        } else {
            0.0
        };
        self.workspace_fit = Some(WorkspaceFit {
            camera: self.camera_generation,
            geometry: self.geometry_epoch,
            pixels: None,
            minimum_distance,
        });
    }

    pub(crate) fn resize_workspace_fit(&mut self) {
        let Some(mut fit) = self.workspace_fit.take() else { return };
        // Navigation and drawing edits invalidate the old framing.
        if fit.camera != self.camera_generation || fit.geometry != self.geometry_epoch
            || self.current_layout != "Model" || self.active_viewport.is_some()
            || self.model_tiles.borrow().len() != 1
        {
            return;
        }
        if let Some((w, h)) = self.active_camera_pixels().filter(|&(w, h)| {
            w >= 32.0 && h >= 32.0 && fit.pixels != Some((w, h))
        })
        {
            let mut camera = self.camera.borrow_mut();
            let Some((min, max)) = camera.fitted_model_bounds() else { return };
            if camera.projection != Projection::Orthographic || camera.target != (min + max) * 0.5 {
                return;
            }
            let mut next = camera.clone();
            next.fit_to_bounds_bordered(min, max, w / h, Some((w, h)));
            let distance = next.distance.max(fit.minimum_distance);
            if distance.is_finite() && distance != camera.distance {
                camera.distance = distance;
                self.camera_generation += 1;
                fit.camera = self.camera_generation;
            }
            fit.pixels = Some((w, h));
        }
        self.workspace_fit = Some(fit);
    }
}

#[cfg(test)]
mod tests {
    use super::{saved_fit, Scene, WorkspaceFit};

    fn fitted_line() -> Scene {
        let mut scene = Scene::new();
        {
            let mut camera = scene.camera.borrow_mut();
            camera.rotation = glam::Quat::IDENTITY;
            camera.fit_to_bounds_bordered(
                glam::DVec3::new(10., 20., 0.),
                glam::DVec3::new(60., 42., 0.),
                571. / 198.,
                Some((571., 198.)),
            );
        }
        scene.workspace_fit = Some(WorkspaceFit {
            camera: scene.camera_generation,
            geometry: scene.geometry_epoch,
            pixels: None,
            minimum_distance: scene.camera.borrow().distance,
        });
        scene.selection.borrow_mut().view.vp_size = (360., 700.);
        scene
    }

    #[test]
    fn tiled_line_has_a_border_and_maximize_recovers_the_original_scale() {
        let mut scene = fitted_line();
        let initial = scene.camera.borrow().distance;
        scene.resize_workspace_fit();
        assert!(scene.camera.borrow().ortho_size() * 2. * 360. / 700. > 50.);
        let generation = scene.camera_generation;
        scene.resize_workspace_fit();
        assert_eq!(scene.camera_generation, generation);
        scene.selection.borrow_mut().view.vp_size = (1600., 600.);
        scene.resize_workspace_fit();
        assert_eq!(initial, scene.camera.borrow().distance);
    }

    #[test]
    fn zoom_pan_and_geometry_changes_cancel_automatic_framing() {
        for action in 0..3 {
            let mut scene = fitted_line();
            match action {
                0 => {
                    scene.camera.borrow_mut().zoom(3.);
                    scene.camera_generation += 1;
                }
                1 => {
                    scene.camera.borrow_mut().pan_screen(20., 20., 198.);
                    scene.camera_generation += 1;
                }
                _ => scene.geometry_epoch += 1,
            }
            let before = scene.camera.borrow().clone();
            scene.resize_workspace_fit();
            assert_eq!(before.distance, scene.camera.borrow().distance);
            assert_eq!(before.target, scene.camera.borrow().target);
            assert!(scene.workspace_fit.is_none());
        }
    }

    #[test]
    fn saved_line_and_manual_views() {
        assert!(saved_fit(true, 22.666666, 22.0));
        assert!(!saved_fit(false, 22.666666, 22.0));
        assert!(!saved_fit(true, 20.0, 22.0));
        assert!(!saved_fit(true, 44.0, 22.0));
        assert!(!saved_fit(true, f32::NAN, 22.0));
    }
}
