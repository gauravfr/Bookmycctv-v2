# AI model manifests

Reviewed COCO and fire/smoke ONNX weights are bundled with checksum-pinned manifests. Smoking activity, razor-blade and box-cutter models are not bundled because no candidate has passed the required provenance and real-inference checks. See `PROVENANCE.md` before enabling or replacing any model.

Each manifest must contain `modelId`, `version`, `file`, `sha256`, and `outputFormat` (`yolo_v8`, `yolo_v5`, or decoded `yolo_end2end`). It must provide either `labels` or `labelsFrom`, and may contain `inputSize`. The worker verifies the SHA-256 checksum and required labels before loading. Fire, smoke and smoking are never inferred from a general COCO model.

Example:

```json
{"modelId":"reviewed-yolo-coco","version":"1.0","file":"model.onnx","labels":["person","car","motorcycle","bus","truck"],"sha256":"REPLACE_WITH_REAL_SHA256","inputSize":640,"outputFormat":"yolo_v8"}
```

Record the upstream URL, author, training dataset, license, export settings, validation metrics, and checksum in a separate provenance document before enabling a model in production.
