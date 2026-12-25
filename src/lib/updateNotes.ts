// Accept explicit labels and older releases written as plain Markdown bullets.
export function releaseLines(body: string) {
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        line !== "适用于 Apple Silicon Mac。" &&
        !/^v[\d.]+ 用户可在「设置 → 关于与更新」中升级。首次安装请下载 DMG，将 GitCanvas 拖入「应用程序」。此版本使用临时签名，未经 Apple 公证。$/.test(
          line,
        ),
    )
    .map((line) => {
      const text = line.replace(/^[-*+]\s+/, "");
      const match = text.match(
        /^(新增|优化|修复|改进|更新)(?:[：:]\s*|\s+)?(.+)$/,
      );
      if (match) return { label: match[1], text: match[2] };
      if (/支持|可静默/.test(text)) return { label: "新增", text };
      if (/居中|调整|提升|改善/.test(text)) return { label: "优化", text };
      return { label: "更新", text };
    });
}
