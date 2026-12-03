"""Create a small PNG used to preview local images in Context Flow chat history."""

from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np


OUTPUT = Path(__file__).parent / "images" / "local-image-preview.png"
OUTPUT.parent.mkdir(parents=True, exist_ok=True)

x = np.linspace(0, 2 * np.pi, 400)
figure, axes = plt.subplots(figsize=(8, 4.5), constrained_layout=True)
axes.plot(x, np.sin(x), color="#2878b5", linewidth=2.5, label="sin(x)")
axes.plot(x, np.cos(x), color="#e07a32", linewidth=2.5, label="cos(x)")
axes.axhline(0, color="#687386", linewidth=0.8)
axes.set(
    title="A small local image preview",
    xlabel="x (radians)",
    ylabel="value",
    xlim=(0, 2 * np.pi),
    ylim=(-1.25, 1.25),
)
axes.set_xticks(
    [0, np.pi / 2, np.pi, 3 * np.pi / 2, 2 * np.pi],
    ["0", "π/2", "π", "3π/2", "2π"],
)
axes.grid(color="#dce3ec", linewidth=0.8)
axes.legend(frameon=False, ncol=2, loc="upper right")
figure.savefig(OUTPUT, dpi=160, facecolor="#fbfcff")
plt.close(figure)
print(OUTPUT)
