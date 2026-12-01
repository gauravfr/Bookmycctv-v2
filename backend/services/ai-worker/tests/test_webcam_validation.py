from tools.analyze_webcam_evidence import crop_bounds
import numpy as np

from app.detectors.object_detector import Detection
from tools.webcam_validation import image_quality, normalize_key, threshold_counts


def test_scenario_keys_accept_uppercase_and_lowercase():
    assert normalize_key(ord("K")) == ord("k")
    assert normalize_key(ord("x")) == ord("x")
    assert normalize_key(ord("Q")) == ord("q")


def test_evidence_crop_uses_xywh_and_clamps_to_frame():
    assert crop_bounds((100, 50, 40, 20), (200, 300, 3), 10) == (90, 40, 150, 80)
    assert crop_bounds((0, 0, 20, 20), (100, 100, 3), 10) == (0, 0, 30, 30)


def test_quality_metrics_and_threshold_comparison_are_reproducible():
    mean_luma, dark_percent, blur_variance = image_quality(np.zeros((10, 10, 3), dtype=np.uint8))
    assert (mean_luma, dark_percent, blur_variance) == (0.0, 100.0, 0.0)
    detections = [
        Detection("knife", .26, (0, 0, 1, 1)),
        Detection("scissors", .36, (0, 0, 1, 1)),
        Detection("knife", .41, (0, 0, 1, 1)),
    ]
    assert threshold_counts(detections) == {"0.25": 3, "0.35": 2, "0.40": 1}
