# Baseline audit

Workspace D:\OLD\LamaStudio started empty. Cloned the repository specified in the request. Baseline main commit e9088378478001043277aa81dce613e94fe0c445 had a clean tree. Upgrade branch is upgrade/v0.4-audio-engineering.

Node 24.21.0 on Windows. The two FFmpeg-dependent baseline tests failed while npm ci was incomplete because the bundled executable was absent. Using the existing system FFmpeg 9.0.2 via FFMPEG_BIN, all 11 baseline tests passed. Verified presence of loudnorm, afftdn, adeclick, adeclip, deesser and showspectrumpic in that build. No alignment or separation model was found or downloaded. Initial server start failed while the ONNX npm package was incomplete.

Audio Tools mastering and analysis had a 600-second cutoff. Source version processing additionally rejected long takes and converted individual steps to different rates and precisions. The legacy join UI caps the count at eight and explicitly uses stereo. Model-based and video paths need separate verification.
