export type ObsidianFileKind =
  | 'markdown'
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'document'
  | 'text'
  | 'binary';

export interface ObsidianFileTypeInfo {
  kind: ObsidianFileKind;
  ext: string;
  mimeType: string;
  label: string;
  highlightLang?: string;
  /** True for formats that could execute scripts if served unsandboxed (SVG, HTML, XML) */
  isSandboxAsset: boolean;
  /** True for image formats that Safari/WKWebView decodes natively but Chromium may need macOS sips transcode */
  canTranscodeImageOnDarwin: boolean;
  /** True for OS executables/scripts that must NEVER be launched via open-external */
  isDangerousExecutable: boolean;
}

export const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown']);

export const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.pjpeg': 'image/jpeg',
  '.pjp': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.apng': 'image/apng',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.jxl': 'image/jxl'
};

export const VIDEO_MIME_TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.3gp': 'video/3gpp',
  '.3g2': 'video/3gpp2',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.m2ts': 'video/mp2t'
};

export const AUDIO_MIME_TYPES: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.weba': 'audio/webm',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.wma': 'audio/x-ms-wma'
};

export const DOCUMENT_MIME_TYPES: Readonly<Record<string, { mimeType: string; label: string; highlightLang?: string }>> = {
  '.docx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    label: 'Word 文档'
  },
  '.xlsx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    label: 'Excel 表格'
  },
  '.pptx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    label: 'PowerPoint 演示文稿'
  },
  '.html': {
    mimeType: 'text/html; charset=utf-8',
    label: 'HTML 网页',
    highlightLang: 'xml'
  },
  '.htm': {
    mimeType: 'text/html; charset=utf-8',
    label: 'HTML 网页',
    highlightLang: 'xml'
  },
  '.csv': {
    mimeType: 'text/csv; charset=utf-8',
    label: 'CSV 表格',
    highlightLang: 'plaintext'
  },
  '.tsv': {
    mimeType: 'text/tab-separated-values; charset=utf-8',
    label: 'TSV 表格',
    highlightLang: 'plaintext'
  },
  '.canvas': {
    mimeType: 'application/json; charset=utf-8',
    label: 'Obsidian Canvas 白板',
    highlightLang: 'json'
  }
};

export const TEXT_CODE_TYPES: Readonly<Record<string, { mimeType: string; label: string; highlightLang: string }>> = {
  '.txt': { mimeType: 'text/plain; charset=utf-8', label: '纯文本', highlightLang: 'plaintext' },
  '.log': { mimeType: 'text/plain; charset=utf-8', label: '日志文件', highlightLang: 'plaintext' },
  '.json': { mimeType: 'application/json; charset=utf-8', label: 'JSON 数据', highlightLang: 'json' },
  '.jsonl': { mimeType: 'application/x-ndjson; charset=utf-8', label: 'JSONL 数据', highlightLang: 'json' },
  '.excalidraw': { mimeType: 'application/json; charset=utf-8', label: 'Excalidraw 绘图', highlightLang: 'json' },
  '.xml': { mimeType: 'application/xml; charset=utf-8', label: 'XML 文档', highlightLang: 'xml' },
  '.yaml': { mimeType: 'text/yaml; charset=utf-8', label: 'YAML 配置', highlightLang: 'yaml' },
  '.yml': { mimeType: 'text/yaml; charset=utf-8', label: 'YAML 配置', highlightLang: 'yaml' },
  '.toml': { mimeType: 'text/plain; charset=utf-8', label: 'TOML 配置', highlightLang: 'ini' },
  '.ini': { mimeType: 'text/plain; charset=utf-8', label: 'INI 配置', highlightLang: 'ini' },
  '.conf': { mimeType: 'text/plain; charset=utf-8', label: '配置文件', highlightLang: 'ini' },
  '.cfg': { mimeType: 'text/plain; charset=utf-8', label: '配置文件', highlightLang: 'ini' },
  '.properties': { mimeType: 'text/plain; charset=utf-8', label: '属性配置', highlightLang: 'properties' },
  '.css': { mimeType: 'text/css; charset=utf-8', label: 'CSS 样式表', highlightLang: 'css' },
  '.scss': { mimeType: 'text/plain; charset=utf-8', label: 'SCSS 样式', highlightLang: 'scss' },
  '.less': { mimeType: 'text/plain; charset=utf-8', label: 'Less 样式', highlightLang: 'less' },
  '.js': { mimeType: 'text/javascript; charset=utf-8', label: 'JavaScript', highlightLang: 'javascript' },
  '.mjs': { mimeType: 'text/javascript; charset=utf-8', label: 'JavaScript (ESM)', highlightLang: 'javascript' },
  '.cjs': { mimeType: 'text/javascript; charset=utf-8', label: 'JavaScript (CJS)', highlightLang: 'javascript' },
  '.jsx': { mimeType: 'text/plain; charset=utf-8', label: 'JSX', highlightLang: 'javascript' },
  '.ts': { mimeType: 'text/plain; charset=utf-8', label: 'TypeScript', highlightLang: 'typescript' },
  '.mts': { mimeType: 'text/plain; charset=utf-8', label: 'TypeScript (ESM)', highlightLang: 'typescript' },
  '.cts': { mimeType: 'text/plain; charset=utf-8', label: 'TypeScript (CJS)', highlightLang: 'typescript' },
  '.tsx': { mimeType: 'text/plain; charset=utf-8', label: 'TSX', highlightLang: 'typescript' },
  '.py': { mimeType: 'text/plain; charset=utf-8', label: 'Python', highlightLang: 'python' },
  '.rb': { mimeType: 'text/plain; charset=utf-8', label: 'Ruby', highlightLang: 'ruby' },
  '.go': { mimeType: 'text/plain; charset=utf-8', label: 'Go', highlightLang: 'go' },
  '.rs': { mimeType: 'text/plain; charset=utf-8', label: 'Rust', highlightLang: 'rust' },
  '.java': { mimeType: 'text/plain; charset=utf-8', label: 'Java', highlightLang: 'java' },
  '.kt': { mimeType: 'text/plain; charset=utf-8', label: 'Kotlin', highlightLang: 'kotlin' },
  '.swift': { mimeType: 'text/plain; charset=utf-8', label: 'Swift', highlightLang: 'swift' },
  '.c': { mimeType: 'text/plain; charset=utf-8', label: 'C', highlightLang: 'c' },
  '.cc': { mimeType: 'text/plain; charset=utf-8', label: 'C++', highlightLang: 'cpp' },
  '.cpp': { mimeType: 'text/plain; charset=utf-8', label: 'C++', highlightLang: 'cpp' },
  '.h': { mimeType: 'text/plain; charset=utf-8', label: 'C/C++ 头文件', highlightLang: 'c' },
  '.hpp': { mimeType: 'text/plain; charset=utf-8', label: 'C++ 头文件', highlightLang: 'cpp' },
  '.cs': { mimeType: 'text/plain; charset=utf-8', label: 'C#', highlightLang: 'csharp' },
  '.php': { mimeType: 'text/plain; charset=utf-8', label: 'PHP', highlightLang: 'php' },
  '.sh': { mimeType: 'text/plain; charset=utf-8', label: 'Shell 脚本', highlightLang: 'bash' },
  '.bash': { mimeType: 'text/plain; charset=utf-8', label: 'Bash 脚本', highlightLang: 'bash' },
  '.zsh': { mimeType: 'text/plain; charset=utf-8', label: 'Zsh 脚本', highlightLang: 'bash' },
  '.sql': { mimeType: 'text/plain; charset=utf-8', label: 'SQL 脚本', highlightLang: 'sql' },
  '.graphql': { mimeType: 'text/plain; charset=utf-8', label: 'GraphQL', highlightLang: 'graphql' },
  '.gql': { mimeType: 'text/plain; charset=utf-8', label: 'GraphQL', highlightLang: 'graphql' },
  '.vue': { mimeType: 'text/plain; charset=utf-8', label: 'Vue 组件', highlightLang: 'xml' },
  '.svelte': { mimeType: 'text/plain; charset=utf-8', label: 'Svelte 组件', highlightLang: 'xml' },
  '.srt': { mimeType: 'text/plain; charset=utf-8', label: 'SRT 字幕', highlightLang: 'plaintext' },
  '.vtt': { mimeType: 'text/vtt; charset=utf-8', label: 'WebVTT 字幕', highlightLang: 'plaintext' },
  '.tex': { mimeType: 'text/plain; charset=utf-8', label: 'LaTeX 文档', highlightLang: 'plaintext' },
  '.bib': { mimeType: 'text/plain; charset=utf-8', label: 'BibTeX 引用', highlightLang: 'plaintext' },
  '.org': { mimeType: 'text/plain; charset=utf-8', label: 'Org 文档', highlightLang: 'plaintext' },
  '.rst': { mimeType: 'text/plain; charset=utf-8', label: 'reStructuredText', highlightLang: 'plaintext' },
  '.diff': { mimeType: 'text/plain; charset=utf-8', label: 'Diff 补丁', highlightLang: 'diff' },
  '.patch': { mimeType: 'text/plain; charset=utf-8', label: 'Patch 补丁', highlightLang: 'diff' }
};

const BINARY_TYPE_LABELS: Readonly<Record<string, { mimeType: string; label: string }>> = {
  '.doc': { mimeType: 'application/msword', label: 'Word 文档 (.doc)' },
  '.xls': { mimeType: 'application/vnd.ms-excel', label: 'Excel 表格 (.xls)' },
  '.ppt': { mimeType: 'application/vnd.ms-powerpoint', label: 'PowerPoint (.ppt)' },
  '.pages': { mimeType: 'application/octet-stream', label: 'Apple Pages 文稿' },
  '.numbers': { mimeType: 'application/octet-stream', label: 'Apple Numbers 表格' },
  '.key': { mimeType: 'application/octet-stream', label: 'Apple Keynote 演示' },
  '.rtf': { mimeType: 'application/rtf', label: 'RTF 富文本' },
  '.epub': { mimeType: 'application/epub+zip', label: 'EPUB 电子书' },
  '.zip': { mimeType: 'application/zip', label: 'ZIP 压缩包' },
  '.rar': { mimeType: 'application/vnd.rar', label: 'RAR 压缩包' },
  '.7z': { mimeType: 'application/x-7z-compressed', label: '7-Zip 压缩包' },
  '.tar': { mimeType: 'application/x-tar', label: 'TAR 归档包' },
  '.gz': { mimeType: 'application/gzip', label: 'GZip 压缩包' },
  '.dmg': { mimeType: 'application/octet-stream', label: 'macOS 磁盘镜像' },
  '.psd': { mimeType: 'image/vnd.adobe.photoshop', label: 'Photoshop 源文件' },
  '.ai': { mimeType: 'application/postscript', label: 'Illustrator 矢量图' },
  '.sketch': { mimeType: 'application/octet-stream', label: 'Sketch 设计稿' },
  '.fig': { mimeType: 'application/octet-stream', label: 'Figma 设计稿' },
  '.xmind': { mimeType: 'application/octet-stream', label: 'XMind 思维导图' },
  '.mindnode': { mimeType: 'application/octet-stream', label: 'MindNode 思维导图' }
};

const SANDBOX_ASSET_EXTENSIONS = new Set(['.svg', '.html', '.htm', '.xhtml', '.xml']);
const DARWIN_TRANSCODE_IMAGE_EXTENSIONS = new Set(['.heic', '.heif', '.tif', '.tiff']);
const DANGEROUS_EXECUTABLE_EXTENSIONS = new Set([
  '.app',
  '.command',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.bat',
  '.cmd',
  '.exe',
  '.msi',
  '.com',
  '.scr',
  '.vbs',
  '.vbe',
  '.ps1',
  '.psm1',
  '.pkg',
  '.jar',
  '.dmg',
  '.workflow',
  '.scpt',
  '.applescript',
  '.reg',
  '.hta',
  '.lnk'
]);

const KNOWN_TEXT_BASENAMES = new Set([
  'readme',
  'license',
  'licence',
  'changelog',
  'makefile',
  'dockerfile',
  'procfile',
  'gemfile',
  'rakefile'
]);

export function extractFileExtension(filePathOrName: string): string {
  const cleaned = filePathOrName.trim().replace(/\\/g, '/');
  const slashIdx = cleaned.lastIndexOf('/');
  const base = slashIdx >= 0 ? cleaned.slice(slashIdx + 1) : cleaned;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx).toLowerCase();
}

export function classifyObsidianFile(filePathOrName: string): ObsidianFileTypeInfo {
  const ext = extractFileExtension(filePathOrName);
  const cleaned = filePathOrName.trim().replace(/\\/g, '/');
  const base = (cleaned.lastIndexOf('/') >= 0 ? cleaned.slice(cleaned.lastIndexOf('/') + 1) : cleaned).toLowerCase();

  const isSandboxAsset = SANDBOX_ASSET_EXTENSIONS.has(ext);
  const canTranscodeImageOnDarwin = DARWIN_TRANSCODE_IMAGE_EXTENSIONS.has(ext);
  const isDangerousExecutable = DANGEROUS_EXECUTABLE_EXTENSIONS.has(ext);

  if (MARKDOWN_EXTENSIONS.has(ext)) {
    return {
      kind: 'markdown',
      ext,
      mimeType: 'text/markdown; charset=utf-8',
      label: 'Markdown 笔记',
      highlightLang: 'markdown',
      isSandboxAsset: false,
      canTranscodeImageOnDarwin: false,
      isDangerousExecutable: false
    };
  }

  if (IMAGE_MIME_TYPES[ext]) {
    return {
      kind: 'image',
      ext,
      mimeType: IMAGE_MIME_TYPES[ext],
      label: `${ext.slice(1).toUpperCase()} 图片`,
      isSandboxAsset,
      canTranscodeImageOnDarwin,
      isDangerousExecutable: false
    };
  }

  if (VIDEO_MIME_TYPES[ext]) {
    return {
      kind: 'video',
      ext,
      mimeType: VIDEO_MIME_TYPES[ext],
      label: `${ext.slice(1).toUpperCase()} 视频`,
      isSandboxAsset: false,
      canTranscodeImageOnDarwin: false,
      isDangerousExecutable: false
    };
  }

  if (AUDIO_MIME_TYPES[ext]) {
    return {
      kind: 'audio',
      ext,
      mimeType: AUDIO_MIME_TYPES[ext],
      label: `${ext.slice(1).toUpperCase()} 音频`,
      isSandboxAsset: false,
      canTranscodeImageOnDarwin: false,
      isDangerousExecutable: false
    };
  }

  if (ext === '.pdf') {
    return {
      kind: 'pdf',
      ext,
      mimeType: 'application/pdf',
      label: 'PDF 文档',
      isSandboxAsset: false,
      canTranscodeImageOnDarwin: false,
      isDangerousExecutable: false
    };
  }

  if (DOCUMENT_MIME_TYPES[ext]) {
    const doc = DOCUMENT_MIME_TYPES[ext];
    return {
      kind: 'document',
      ext,
      mimeType: doc.mimeType,
      label: doc.label,
      highlightLang: doc.highlightLang,
      isSandboxAsset,
      canTranscodeImageOnDarwin: false,
      isDangerousExecutable
    };
  }

  if (TEXT_CODE_TYPES[ext]) {
    const t = TEXT_CODE_TYPES[ext];
    return {
      kind: 'text',
      ext,
      mimeType: t.mimeType,
      label: t.label,
      highlightLang: t.highlightLang,
      isSandboxAsset,
      canTranscodeImageOnDarwin: false,
      isDangerousExecutable
    };
  }

  if (!ext && KNOWN_TEXT_BASENAMES.has(base)) {
    return {
      kind: 'text',
      ext: '',
      mimeType: 'text/plain; charset=utf-8',
      label: '纯文本',
      highlightLang: 'plaintext',
      isSandboxAsset: false,
      canTranscodeImageOnDarwin: false,
      isDangerousExecutable: false
    };
  }

  const binInfo = BINARY_TYPE_LABELS[ext];
  return {
    kind: 'binary',
    ext,
    mimeType: binInfo?.mimeType ?? 'application/octet-stream',
    label: binInfo?.label ?? (ext ? `${ext.slice(1).toUpperCase()} 文件` : '文件'),
    isSandboxAsset,
    canTranscodeImageOnDarwin: false,
    isDangerousExecutable
  };
}

export function isObsidianMarkdownPath(filePath: string): boolean {
  return MARKDOWN_EXTENSIONS.has(extractFileExtension(filePath));
}

export function isObsidianImagePath(filePath: string): boolean {
  return Boolean(IMAGE_MIME_TYPES[extractFileExtension(filePath)]);
}

export function isObsidianVideoPath(filePath: string): boolean {
  return Boolean(VIDEO_MIME_TYPES[extractFileExtension(filePath)]);
}

export function isObsidianAudioPath(filePath: string): boolean {
  return Boolean(AUDIO_MIME_TYPES[extractFileExtension(filePath)]);
}

export function isObsidianPdfPath(filePath: string): boolean {
  return extractFileExtension(filePath) === '.pdf';
}

export function isKnownNonMarkdownExtension(ext: string): boolean {
  const lower = ext.toLowerCase();
  if (!lower || MARKDOWN_EXTENSIONS.has(lower)) return false;
  return Boolean(
    IMAGE_MIME_TYPES[lower] ||
      VIDEO_MIME_TYPES[lower] ||
      AUDIO_MIME_TYPES[lower] ||
      lower === '.pdf' ||
      DOCUMENT_MIME_TYPES[lower] ||
      TEXT_CODE_TYPES[lower] ||
      BINARY_TYPE_LABELS[lower]
  );
}

export function isUploadableObsidianAssetExt(ext: string): boolean {
  const lower = ext.toLowerCase();
  if (!lower || lower === '.svg') return false;
  if (DANGEROUS_EXECUTABLE_EXTENSIONS.has(lower)) return false;
  return Boolean(
    IMAGE_MIME_TYPES[lower] ||
      VIDEO_MIME_TYPES[lower] ||
      AUDIO_MIME_TYPES[lower] ||
      lower === '.pdf'
  );
}

export function getObsidianExtensionBadge(nameOrPath: string): string {
  const ext = extractFileExtension(nameOrPath);
  if (!ext) return 'FILE';
  return ext.slice(1).toUpperCase().slice(0, 8);
}

export function formatObsidianFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}
