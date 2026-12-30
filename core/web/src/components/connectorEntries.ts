export type ConnectorQuickAction = 'paste-chat' | 'import-file';

export interface EntryGuideStep {
  title: string;
  subtitle?: string;
  steps: string[];
  /** At most ONE external jump button for this step */
  actionLink?: {
    label: string;
    url: string;
  };
  nextLabel?: string;
}

export interface EntryFieldOverride {
  label?: string;
  placeholder?: string;
  helpText?: string;
}

export interface EntryConfigStep {
  title: string;
  subtitle?: string;
  /** Primary fields displayed directly; keep concise (1–4 essential inputs) */
  primaryFields: string[];
  /** Secondary fields tucked inside a collapsed "更多设置" disclosure */
  advancedFields?: string[];
  fieldOverrides?: Record<string, EntryFieldOverride>;
  /** Optional shortcut inside the form (e.g. direct file upload) */
  secondaryQuickAction?: {
    label: string;
    action: ConnectorQuickAction;
  };
}

export interface ConnectorSubEntry {
  id: string;
  shortLabel: string;
  name: string;
  hint: string;
  group?: string;
  badge?: string;
  /** When set, clicking this entry immediately opens the quick-action dialog */
  quickAction?: ConnectorQuickAction;
  /** Settings automatically applied when this entry is selected */
  presetSettings?: Record<string, unknown>;
  /** Optional preparation step; omitted when no external action is needed */
  guideStep?: EntryGuideStep;
  /** Main configuration form step */
  configStep?: EntryConfigStep;
}

export interface ConnectorEntrySpec {
  connectorId: string;
  /** Concise 1-line summary shown on the Hub card */
  cardSummary: string;
  /** Picker modal title */
  pickerTitle: string;
  /** Picker modal 1-line subtitle */
  pickerSubtitle: string;
  entries: ConnectorSubEntry[];
  detectActiveEntryId?: (settings: Record<string, unknown>) => string | null;
}

const EMAIL_ADVANCED_FIELDS = ['mailboxes', 'lookbackDays', 'maxPerSync', 'skipNoise'];

const LOCAL_DOCS_ADVANCED_FIELDS = [
  'extensions',
  'excludePatterns',
  'maxFileSizeMb',
  'maxFilesPerSync'
];

const AGENT_LOGS_ADVANCED_FIELDS = [
  'lookbackDays',
  'maxSessionsPerSync',
  'maxFileSizeMb',
  'redactSecrets'
];

export const CONNECTOR_ENTRY_SPECS: Record<string, ConnectorEntrySpec> = {
  'email-imap': {
    connectorId: 'email-imap',
    cardSummary: '只读同步收件箱邮件，自动过滤验证码，不改未读状态。',
    pickerTitle: '选择你的邮箱',
    pickerSubtitle: '选好服务商后，仅展示该邮箱对应的设置步骤。',
    detectActiveEntryId: (settings) => {
      const provider = typeof settings.provider === 'string' ? settings.provider.trim().toLowerCase() : '';
      const valid = ['163', 'qq', '126', 'aliyun', 'exmail', 'gmail', 'outlook', 'custom'];
      return valid.includes(provider) ? provider : null;
    },
    entries: [
      {
        id: '163',
        shortLabel: '网易 163',
        name: '网易 163 邮箱',
        hint: 'imap.163.com',
        group: '国内常用邮箱',
        badge: '常用',
        presetSettings: { provider: '163', host: '' },
        guideStep: {
          title: '获取网易 163 授权码',
          subtitle: '请使用网页版生成的 16 位授权码（不是登录密码）。',
          steps: [
            '登录网易 163 邮箱网页版',
            '点击顶部「设置」→「POP3/SMTP/IMAP」',
            '开启「IMAP/SMTP 服务」，新增授权密码并复制 16 位授权码'
          ],
          actionLink: {
            label: '打开网易 163 邮箱',
            url: 'https://mail.163.com'
          },
          nextLabel: '已拿到授权码，下一步'
        },
        configStep: {
          title: '填写 163 邮箱账号',
          primaryFields: ['email', 'authCode'],
          advancedFields: EMAIL_ADVANCED_FIELDS,
          fieldOverrides: {
            email: {
              label: '163 邮箱账号',
              placeholder: 'yourname@163.com',
              helpText: ''
            },
            authCode: {
              label: '16 位授权码',
              placeholder: '粘贴刚才生成的 16 位授权码',
              helpText: ''
            }
          }
        }
      },
      {
        id: 'qq',
        shortLabel: 'QQ 邮箱',
        name: 'QQ 邮箱',
        hint: 'imap.qq.com',
        group: '国内常用邮箱',
        badge: '常用',
        presetSettings: { provider: 'qq', host: '' },
        guideStep: {
          title: '获取 QQ 邮箱授权码',
          subtitle: '请使用网页版生成的 16 位授权码（不是 QQ 密码）。',
          steps: [
            '登录 QQ 邮箱网页版',
            '点击顶部「设置」→「账户」，下拉找到「POP3/IMAP/SMTP」',
            '开启「IMAP/SMTP 服务」，按提示发短信获取 16 位授权码'
          ],
          actionLink: {
            label: '打开 QQ 邮箱',
            url: 'https://mail.qq.com'
          },
          nextLabel: '已拿到授权码，下一步'
        },
        configStep: {
          title: '填写 QQ 邮箱账号',
          primaryFields: ['email', 'authCode'],
          advancedFields: EMAIL_ADVANCED_FIELDS,
          fieldOverrides: {
            email: {
              label: 'QQ 邮箱账号',
              placeholder: 'yourname@qq.com',
              helpText: ''
            },
            authCode: {
              label: '16 位授权码',
              placeholder: '粘贴刚才生成的 16 位授权码',
              helpText: ''
            }
          }
        }
      },
      {
        id: '126',
        shortLabel: '网易 126',
        name: '网易 126 邮箱',
        hint: 'imap.126.com',
        group: '国内常用邮箱',
        presetSettings: { provider: '126', host: '' },
        guideStep: {
          title: '获取网易 126 授权码',
          subtitle: '请使用网页版生成的 16 位授权码（不是登录密码）。',
          steps: [
            '登录网易 126 邮箱网页版',
            '点击顶部「设置」→「POP3/SMTP/IMAP」',
            '开启「IMAP/SMTP 服务」，新增授权密码并复制 16 位授权码'
          ],
          actionLink: {
            label: '打开网易 126 邮箱',
            url: 'https://mail.126.com'
          },
          nextLabel: '已拿到授权码，下一步'
        },
        configStep: {
          title: '填写 126 邮箱账号',
          primaryFields: ['email', 'authCode'],
          advancedFields: EMAIL_ADVANCED_FIELDS,
          fieldOverrides: {
            email: {
              label: '126 邮箱账号',
              placeholder: 'yourname@126.com',
              helpText: ''
            },
            authCode: {
              label: '16 位授权码',
              placeholder: '粘贴刚才生成的 16 位授权码',
              helpText: ''
            }
          }
        }
      },
      {
        id: 'aliyun',
        shortLabel: '阿里企业邮',
        name: '阿里企业邮',
        hint: 'imap.qiye.aliyun.com',
        group: '国内常用邮箱',
        presetSettings: { provider: 'aliyun', host: '' },
        guideStep: {
          title: '获取阿里企业邮专用密码',
          subtitle: '在企业邮网页版开启 IMAP 并生成三方客户端密码。',
          steps: [
            '登录阿里企业邮网页版',
            '进入「设置」→「账户与安全 / 客户端设置」',
            '开启 IMAP 服务并生成客户端专用密码'
          ],
          actionLink: {
            label: '打开阿里企业邮',
            url: 'https://qiye.aliyun.com'
          },
          nextLabel: '已拿到密码，下一步'
        },
        configStep: {
          title: '填写阿里企业邮账号',
          primaryFields: ['email', 'authCode'],
          advancedFields: EMAIL_ADVANCED_FIELDS,
          fieldOverrides: {
            email: {
              label: '企业邮箱地址',
              placeholder: 'name@company.com',
              helpText: ''
            },
            authCode: {
              label: '客户端专用密码',
              placeholder: '粘贴客户端专用密码',
              helpText: ''
            }
          }
        }
      },
      {
        id: 'exmail',
        shortLabel: '腾讯企业邮',
        name: '腾讯企业邮',
        hint: 'imap.exmail.qq.com',
        group: '国内常用邮箱',
        presetSettings: { provider: 'exmail', host: '' },
        guideStep: {
          title: '获取腾讯企业邮专用密码',
          subtitle: '在网页版客户端设置中生成客户端专用密码。',
          steps: [
            '登录腾讯企业邮网页版',
            '进入「设置」→「微信绑定 / 客户端设置」',
            '开启 IMAP 服务并生成客户端专用密码'
          ],
          actionLink: {
            label: '打开腾讯企业邮',
            url: 'https://exmail.qq.com'
          },
          nextLabel: '已拿到密码，下一步'
        },
        configStep: {
          title: '填写腾讯企业邮账号',
          primaryFields: ['email', 'authCode'],
          advancedFields: EMAIL_ADVANCED_FIELDS,
          fieldOverrides: {
            email: {
              label: '企业邮箱地址',
              placeholder: 'name@company.com',
              helpText: ''
            },
            authCode: {
              label: '客户端专用密码',
              placeholder: '粘贴客户端专用密码',
              helpText: ''
            }
          }
        }
      },
      {
        id: 'gmail',
        shortLabel: 'Gmail',
        name: 'Gmail',
        hint: 'imap.gmail.com',
        group: '海外与自定义',
        presetSettings: { provider: 'gmail', host: '' },
        guideStep: {
          title: '获取 Gmail 应用专用密码',
          subtitle: '需先开启两步验证，再创建一个应用专用密码。',
          steps: [
            '打开 Google 账号「应用专用密码」页面',
            '输入名称（如 C-Zero）并点击创建',
            '复制生成的 16 位应用专用密码'
          ],
          actionLink: {
            label: '打开 Google 应用密码页',
            url: 'https://myaccount.google.com/apppasswords'
          },
          nextLabel: '已拿到密码，下一步'
        },
        configStep: {
          title: '填写 Gmail 账号',
          primaryFields: ['email', 'authCode'],
          advancedFields: EMAIL_ADVANCED_FIELDS,
          fieldOverrides: {
            email: {
              label: 'Gmail 邮箱地址',
              placeholder: 'yourname@gmail.com',
              helpText: ''
            },
            authCode: {
              label: '应用专用密码 (App Password)',
              placeholder: '粘贴 16 位应用专用密码',
              helpText: ''
            }
          }
        }
      },
      {
        id: 'outlook',
        shortLabel: 'Outlook',
        name: 'Outlook / Office 365',
        hint: 'outlook.office365.com',
        group: '海外与自定义',
        presetSettings: { provider: 'outlook', host: '' },
        guideStep: {
          title: '获取 Outlook 应用密码',
          subtitle: '开启双重验证后，在账号安全页生成应用密码。',
          steps: [
            '登录 Microsoft 账号安全设置',
            '进入「高级安全选项」并确认开启双重验证',
            '点击「创建新的应用密码」并复制'
          ],
          actionLink: {
            label: '打开 Microsoft 安全页',
            url: 'https://account.microsoft.com/security'
          },
          nextLabel: '已拿到密码，下一步'
        },
        configStep: {
          title: '填写 Outlook 账号',
          primaryFields: ['email', 'authCode'],
          advancedFields: EMAIL_ADVANCED_FIELDS,
          fieldOverrides: {
            email: {
              label: 'Outlook 邮箱地址',
              placeholder: 'yourname@outlook.com',
              helpText: ''
            },
            authCode: {
              label: '应用密码',
              placeholder: '粘贴应用密码',
              helpText: ''
            }
          }
        }
      },
      {
        id: 'custom',
        shortLabel: '自定义 IMAP',
        name: '自定义 IMAP 服务器',
        hint: '自建邮局或其他邮箱',
        group: '海外与自定义',
        presetSettings: { provider: 'custom' },
        configStep: {
          title: '填写自定义 IMAP 服务器',
          subtitle: '输入邮局提供的 IMAP 主机、端口与账号凭据。',
          primaryFields: ['host', 'port', 'email', 'authCode', 'tls'],
          advancedFields: EMAIL_ADVANCED_FIELDS,
          fieldOverrides: {
            host: {
              label: 'IMAP 服务器地址',
              placeholder: 'imap.example.com',
              helpText: ''
            },
            port: {
              label: 'IMAP 端口',
              helpText: 'SSL/TLS 默认为 993'
            },
            email: {
              label: '邮箱账号',
              placeholder: 'you@example.com',
              helpText: ''
            },
            authCode: {
              label: 'IMAP 授权码 / 密码',
              placeholder: '粘贴授权码或密码',
              helpText: ''
            }
          }
        }
      }
    ]
  },

  'local-docs': {
    connectorId: 'local-docs',
    cardSummary: '离线解析本机笔记库与常见文档，按文件变更增量同步。',
    pickerTitle: '选择笔记或文档来源',
    pickerSubtitle: '选一种你常用的整理方式，按需填目录或直接上传文件。',
    detectActiveEntryId: (settings) => {
      const dirs = Array.isArray(settings.directories) ? settings.directories.map(String) : [];
      const joined = dirs.join(' ').toLowerCase();
      if (joined.includes('obsidian')) return 'obsidian';
      if (joined.includes('weread') || joined.includes('微信读书')) return 'weread';
      if (joined.includes('flomo')) return 'flomo';
      return dirs.length > 0 ? 'folder' : null;
    },
    entries: [
      {
        id: 'obsidian',
        shortLabel: 'Obsidian',
        name: 'Obsidian 笔记库',
        hint: '直连本地 Vault 文件夹',
        group: '常用笔记工具',
        badge: '推荐',
        presetSettings: {
          extensions: ['.md', '.markdown'],
          excludePatterns: ['.obsidian', '.trash', '.git', 'node_modules', '.DS_Store']
        },
        configStep: {
          title: '填写 Obsidian 笔记库目录',
          subtitle: '自动读取 Markdown 正文与标签，忽略 .obsidian 隐藏目录。',
          primaryFields: ['directories'],
          advancedFields: LOCAL_DOCS_ADVANCED_FIELDS,
          fieldOverrides: {
            directories: {
              label: 'Vault 根目录路径',
              placeholder: '例如：~/Documents/ObsidianVault（回车添加）',
              helpText: '支持添加多个笔记库，可用 ~ 表示当前用户主目录。'
            }
          },
          secondaryQuickAction: {
            label: '不想配置目录？直接上传单个文件 ->',
            action: 'import-file'
          }
        }
      },
      {
        id: 'weread',
        shortLabel: '微信读书',
        name: '微信读书笔记',
        hint: '导出笔记放目录自动同步',
        group: '常用笔记工具',
        presetSettings: {
          extensions: ['.md', '.txt']
        },
        guideStep: {
          title: '导出微信读书笔记',
          subtitle: '把导出的笔记存入本机固定目录，后续新增会自动入库。',
          steps: [
            '打开微信读书网页版并进入目标书籍',
            '点击导出笔记（Markdown 或纯文本）',
            '保存到固定文件夹（如 ~/Documents/WeRead）'
          ],
          actionLink: {
            label: '打开微信读书网页版',
            url: 'https://weread.qq.com'
          },
          nextLabel: '已准备好目录，下一步'
        },
        configStep: {
          title: '填写微信读书笔记目录',
          primaryFields: ['directories'],
          advancedFields: LOCAL_DOCS_ADVANCED_FIELDS,
          fieldOverrides: {
            directories: {
              label: '笔记存放目录',
              placeholder: '例如：~/Documents/WeRead（回车添加）',
              helpText: ''
            }
          },
          secondaryQuickAction: {
            label: '或直接上传单份笔记文件',
            action: 'import-file'
          }
        }
      },
      {
        id: 'flomo',
        shortLabel: 'Flomo',
        name: 'Flomo 浮墨笔记',
        hint: '解析导出的 HTML 归档',
        group: '常用笔记工具',
        presetSettings: {
          extensions: ['.html', '.htm', '.md']
        },
        guideStep: {
          title: '导出 Flomo 备份',
          subtitle: '工作台支持直接解析 Flomo 导出的 HTML 笔记文件。',
          steps: [
            '登录 Flomo 网页版',
            '进入「账号设置」→「导出笔记」下载备份包',
            '解压到本机固定目录（如 ~/Documents/Flomo）'
          ],
          actionLink: {
            label: '打开 Flomo 网页版',
            url: 'https://v.flomoapp.com'
          },
          nextLabel: '已解压目录，下一步'
        },
        configStep: {
          title: '填写 Flomo 解压目录',
          primaryFields: ['directories'],
          advancedFields: LOCAL_DOCS_ADVANCED_FIELDS,
          fieldOverrides: {
            directories: {
              label: 'Flomo 解压目录',
              placeholder: '例如：~/Documents/Flomo（回车添加）',
              helpText: ''
            }
          },
          secondaryQuickAction: {
            label: '或直接上传 HTML 文件',
            action: 'import-file'
          }
        }
      },
      {
        id: 'folder',
        shortLabel: '本地文件夹',
        name: '通用文档文件夹',
        hint: 'Word / PDF / MD / TXT',
        group: '目录与快捷上传',
        presetSettings: {
          extensions: ['.md', '.txt', '.docx', '.pdf', '.html', '.json', '.csv']
        },
        configStep: {
          title: '填写本地文档目录',
          subtitle: '纯本地离线解析，不修改原文件、不上传云端。',
          primaryFields: ['directories'],
          advancedFields: LOCAL_DOCS_ADVANCED_FIELDS,
          fieldOverrides: {
            directories: {
              label: '文档目录路径',
              placeholder: '例如：~/Documents/Work（回车添加）',
              helpText: '支持 Word (.docx)、PDF、Markdown、TXT、HTML、CSV、JSON。'
            }
          },
          secondaryQuickAction: {
            label: '不想配置目录？直接上传单个文件 ->',
            action: 'import-file'
          }
        }
      },
      {
        id: 'direct-upload',
        shortLabel: '上传文件',
        name: '直接上传单份文档',
        hint: '免配置目录，拖入即入库',
        group: '目录与快捷上传',
        badge: '免配置',
        quickAction: 'import-file'
      }
    ]
  },

  'agent-logs': {
    connectorId: 'agent-logs',
    cardSummary: '自动查找本机的 AI 会话，一键导入知识库。',
    pickerTitle: '选择本机 AI 对话记录来源',
    pickerSubtitle: '零密钥、100% 离线只读，自动剔除工具噪声与敏感令牌。',
    detectActiveEntryId: (settings) => {
      const sources = Array.isArray(settings.sources)
        ? settings.sources.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
        : [];
      const dirs = Array.isArray(settings.directories)
        ? settings.directories.map((d) => String(d).trim()).filter(Boolean)
        : [];
      if (sources.length === 0 && dirs.length > 0) return 'custom-dir';
      if (sources.length === 1) {
        const single = sources[0];
        if (single === 'codex') return 'codex';
        if (single === 'claude-code') return 'claude-code';
        if (single === 'antigravity') return 'antigravity';
        if (single === 'opencode') return 'opencode';
        if (single === 'cursor' || single === 'gemini-cli') return 'cursor';
      }
      if (sources.length > 1) return 'auto-all';
      return null;
    },
    entries: [
      {
        id: 'auto-all',
        shortLabel: '全自动发现',
        name: '自动扫描全部本机 AI 对话',
        hint: 'Codex / Claude Code / Antigravity / OpenCode / Cursor',
        group: '一键自动发现',
        badge: '推荐',
        presetSettings: {
          sources: ['codex', 'claude-code', 'opencode', 'antigravity', 'cursor', 'gemini-cli'],
          directories: [],
          redactSecrets: true
        },
        configStep: {
          title: '确认自动扫描的本机 AI 来源',
          subtitle: '已启用全部常见本机智能体会话目录，入库前自动脱敏所有 API Key 与 Token。',
          primaryFields: ['sources', 'directories'],
          advancedFields: AGENT_LOGS_ADVANCED_FIELDS,
          fieldOverrides: {
            sources: {
              label: '自动扫描的智能体来源',
              placeholder: '点击下方芯片快速勾选，或输入来源 ID 回车添加',
              helpText: '仅扫描本机已存在的目录，未安装的智能体会自动跳过。'
            },
            directories: {
              label: '额外自定义对话目录（可选）',
              placeholder: '例如：~/.codex/sessions 或导出的对话文件夹',
              helpText: '留空时仅按上方选中的智能体默认目录扫描，支持 ~ 主目录简写。'
            }
          }
        }
      },
      {
        id: 'codex',
        shortLabel: 'Codex',
        name: 'Codex 本地会话记录',
        hint: '~/.codex/sessions (JSONL)',
        group: '按单个智能体选择',
        presetSettings: {
          sources: ['codex'],
          redactSecrets: true
        },
        configStep: {
          title: '配置 Codex 本地对话同步',
          subtitle: '只读解析 ~/.codex/sessions 中的人机问答与架构决策，自动过滤工具调用噪声。',
          primaryFields: ['sources', 'directories'],
          advancedFields: AGENT_LOGS_ADVANCED_FIELDS,
          fieldOverrides: {
            directories: {
              label: '补充 Codex 会话目录（可选）',
              placeholder: '默认自动扫描 ~/.codex/sessions',
              helpText: '如需覆盖或补充历史归档目录可在此添加。'
            }
          }
        }
      },
      {
        id: 'claude-code',
        shortLabel: 'Claude Code',
        name: 'Claude Code 本地项目会话',
        hint: '~/.claude/projects (JSONL)',
        group: '按单个智能体选择',
        presetSettings: {
          sources: ['claude-code'],
          redactSecrets: true
        },
        configStep: {
          title: '配置 Claude Code 对话同步',
          subtitle: '只读扫描 ~/.claude/projects 会话日志，自动剥离敏感凭据与工具输出。',
          primaryFields: ['sources', 'directories'],
          advancedFields: AGENT_LOGS_ADVANCED_FIELDS,
          fieldOverrides: {
            directories: {
              label: '补充 Claude Code 日志目录（可选）',
              placeholder: '默认自动扫描 ~/.claude/projects',
              helpText: ''
            }
          }
        }
      },
      {
        id: 'antigravity',
        shortLabel: 'Antigravity',
        name: 'Antigravity 对话与笔记',
        hint: '~/.gemini/antigravity/brain',
        group: '按单个智能体选择',
        presetSettings: {
          sources: ['antigravity'],
          redactSecrets: true
        },
        configStep: {
          title: '配置 Antigravity 对话同步',
          subtitle: '只读解析 ~/.gemini/antigravity/brain 中的对话记录与产出文档，跳过内部元数据。',
          primaryFields: ['sources', 'directories'],
          advancedFields: AGENT_LOGS_ADVANCED_FIELDS,
          fieldOverrides: {
            directories: {
              label: '补充 Antigravity 目录（可选）',
              placeholder: '默认自动扫描 ~/.gemini/antigravity/brain',
              helpText: ''
            }
          }
        }
      },
      {
        id: 'opencode',
        shortLabel: 'OpenCode',
        name: 'OpenCode 本地会话',
        hint: '~/.local/share/opencode',
        group: '按单个智能体选择',
        presetSettings: {
          sources: ['opencode'],
          redactSecrets: true
        },
        configStep: {
          title: '配置 OpenCode 对话同步',
          subtitle: '只读扫描 OpenCode 本机会话记录并自动沉淀到本地知识库。',
          primaryFields: ['sources', 'directories'],
          advancedFields: AGENT_LOGS_ADVANCED_FIELDS
        }
      },
      {
        id: 'cursor',
        shortLabel: 'Cursor',
        name: 'Cursor / Gemini CLI 会话',
        hint: '本机 IDE 与 CLI 对话记录',
        group: '按单个智能体选择',
        presetSettings: {
          sources: ['cursor', 'gemini-cli'],
          redactSecrets: true
        },
        configStep: {
          title: '配置 Cursor / Gemini CLI 对话同步',
          subtitle: '读取本机 Cursor / Gemini CLI 会话目录，也可在下方补充导出的 Markdown 对话目录。',
          primaryFields: ['sources', 'directories'],
          advancedFields: AGENT_LOGS_ADVANCED_FIELDS
        }
      },
      {
        id: 'custom-dir',
        shortLabel: '自定义目录',
        name: '指定自定义对话日志目录',
        hint: '导入任意 JSONL / JSON / MD 对话目录',
        group: '自定义路径',
        presetSettings: {
          sources: [],
          redactSecrets: true
        },
        configStep: {
          title: '填写自定义对话日志目录',
          subtitle: '适合同步你手动归档或导出的 AI 对话文件夹（支持 JSONL / JSON / Markdown）。',
          primaryFields: ['directories'],
          advancedFields: ['sources', ...AGENT_LOGS_ADVANCED_FIELDS],
          fieldOverrides: {
            directories: {
              label: '对话日志目录路径',
              placeholder: '例如：~/Documents/AI-Chats 或 ~/.codex/sessions（回车添加）',
              helpText: '支持添加多个目录，点击下方快捷目录或输入路径即可实时校验。'
            }
          }
        }
      }
    ]
  },

  'industry-radar': {
    connectorId: 'industry-radar',
    cardSummary: '按 RSS 源或关键词定时追踪公开行业资讯，自动去重打标。',
    pickerTitle: '选择资讯追踪方式',
    pickerSubtitle: '选一套现成源直接开用，或粘贴自己的 RSS 订阅。',
    detectActiveEntryId: (settings) => {
      if (settings.enablePublicSearchFeeds === true && !String(settings.rssUrls ?? '').trim()) {
        return 'keyword-news';
      }
      const urls = String(settings.rssUrls ?? '');
      if (urls.includes('ruanyifeng.com') || urls.includes('sspai.com')) return 'cn-tech';
      if (urls.includes('hnrss.org') || urls.includes('openai.com')) return 'global-ai';
      return urls.trim() ? 'custom-rss' : null;
    },
    entries: [
      {
        id: 'cn-tech',
        shortLabel: '中文科技源',
        name: '中文科技与效率媒体',
        hint: '预填阮一峰博客、少数派',
        group: '一键预设',
        badge: '推荐',
        presetSettings: {
          rssUrls: 'https://www.ruanyifeng.com/blog/atom.xml\nhttps://sspai.com/feed',
          keywords: ['AI Agent', '效率工具', '独立开发'],
          matchMode: 'all',
          enablePublicSearchFeeds: false
        },
        configStep: {
          title: '确认中文科技订阅源',
          subtitle: '已预填常用公开 RSS，可直接下一步或增删链接。',
          primaryFields: ['rssUrls', 'keywords'],
          advancedFields: ['matchMode', 'enablePublicSearchFeeds', 'enableOpenCli', 'maxItemsPerFeed']
        }
      },
      {
        id: 'global-ai',
        shortLabel: '海外 AI 源',
        name: '海外 AI 与开发者动态',
        hint: '预填 Hacker News、OpenAI',
        group: '一键预设',
        presetSettings: {
          rssUrls: 'https://hnrss.org/frontpage\nhttps://openai.com/news/rss.xml',
          keywords: ['AI', 'Agent', 'MCP', 'LLM'],
          matchMode: 'all',
          enablePublicSearchFeeds: false
        },
        configStep: {
          title: '确认海外 AI 订阅源',
          subtitle: '已预填常用技术源，可自由增删链接与关键词。',
          primaryFields: ['rssUrls', 'keywords'],
          advancedFields: ['matchMode', 'enablePublicSearchFeeds', 'enableOpenCli', 'maxItemsPerFeed']
        }
      },
      {
        id: 'keyword-news',
        shortLabel: '关键词追踪',
        name: '关键词公开新闻追踪',
        hint: '只填关键词，自动聚合新闻流',
        group: '自定义订阅',
        presetSettings: {
          enablePublicSearchFeeds: true,
          matchMode: 'keywords-only'
        },
        configStep: {
          title: '填写重点追踪关键词',
          subtitle: '自动按关键词拉取公开新闻 RSS 流（需本机网络可达）。',
          primaryFields: ['keywords'],
          advancedFields: ['rssUrls', 'matchMode', 'enablePublicSearchFeeds', 'maxItemsPerFeed']
        }
      },
      {
        id: 'custom-rss',
        shortLabel: '自定义 RSS',
        name: '自定义 RSS / Atom 订阅',
        hint: '粘贴你自己的博客或行业源',
        group: '自定义订阅',
        presetSettings: {
          enablePublicSearchFeeds: false,
          matchMode: 'all'
        },
        configStep: {
          title: '粘贴 RSS / Atom 链接',
          primaryFields: ['rssUrls', 'keywords'],
          advancedFields: ['matchMode', 'enableOpenCli', 'maxItemsPerFeed']
        }
      }
    ]
  },

  'creator-accounts': {
    connectorId: 'creator-accounts',
    cardSummary: '沉淀各平台作品表现与粉丝评论，辅助复盘与选题。',
    pickerTitle: '选择自媒体平台',
    pickerSubtitle: '选一个平台，按对应后台路径导出表格即可入库。',
    detectActiveEntryId: (settings) => {
      if (settings.useOpenCli === true) return 'opencli';
      const plats = Array.isArray(settings.platforms) ? settings.platforms.map(String) : [];
      if (plats.length === 1) {
        const match = ['xiaohongshu', 'douyin', 'bilibili', 'wechat-oa'].find((p) => p === plats[0]);
        if (match) return match;
      }
      return plats.length > 0 ? 'xiaohongshu' : null;
    },
    entries: [
      {
        id: 'xiaohongshu',
        shortLabel: '小红书',
        name: '小红书创作者',
        hint: '导出笔记数据 CSV 自动复盘',
        group: '主流内容平台',
        badge: '常用',
        presetSettings: { platforms: ['xiaohongshu'], useOpenCli: false },
        guideStep: {
          title: '导出小红书笔记数据',
          subtitle: '导出的表格会自动识别阅读、点赞、收藏与评论字段。',
          steps: [
            '登录小红书创作者服务平台',
            '进入「数据中心」→「笔记数据」',
            '导出 CSV 文件并保存到本机目录'
          ],
          actionLink: {
            label: '打开小红书创作者平台',
            url: 'https://creator.xiaohongshu.com'
          },
          nextLabel: '已导出数据，下一步'
        },
        configStep: {
          title: '配置小红书数据目录',
          primaryFields: ['accountHandle', 'exportDir'],
          advancedFields: ['platforms', 'useOpenCli', 'openCliArgs'],
          fieldOverrides: {
            accountHandle: { label: '小红书昵称', placeholder: '例如：林晨的AI实验室', helpText: '' },
            exportDir: {
              label: 'CSV 存放目录（可选）',
              placeholder: '留空默认 my-space/inbox/creator-accounts',
              helpText: ''
            }
          },
          secondaryQuickAction: {
            label: '或直接上传刚导出的 CSV',
            action: 'import-file'
          }
        }
      },
      {
        id: 'douyin',
        shortLabel: '抖音',
        name: '抖音创作者',
        hint: '导出作品播放与互动表现',
        group: '主流内容平台',
        presetSettings: { platforms: ['douyin'], useOpenCli: false },
        guideStep: {
          title: '导出抖音作品数据',
          subtitle: '自动计算互动率并沉淀头部作品复盘。',
          steps: [
            '登录抖音创作者中心',
            '进入「数据中心」→「作品数据」',
            '导出 CSV / JSON 并保存到本机目录'
          ],
          actionLink: {
            label: '打开抖音创作者中心',
            url: 'https://creator.douyin.com'
          },
          nextLabel: '已导出数据，下一步'
        },
        configStep: {
          title: '配置抖音数据目录',
          primaryFields: ['accountHandle', 'exportDir'],
          advancedFields: ['platforms', 'useOpenCli', 'openCliArgs'],
          fieldOverrides: {
            accountHandle: { label: '抖音昵称', placeholder: '填写你的抖音昵称', helpText: '' },
            exportDir: {
              label: '导出文件目录（可选）',
              placeholder: '留空默认 my-space/inbox/creator-accounts',
              helpText: ''
            }
          },
          secondaryQuickAction: {
            label: '或直接上传导出文件',
            action: 'import-file'
          }
        }
      },
      {
        id: 'bilibili',
        shortLabel: 'B站',
        name: 'B站 UP 主',
        hint: '导出稿件播放与评论数据',
        group: '主流内容平台',
        presetSettings: { platforms: ['bilibili'], useOpenCli: false },
        guideStep: {
          title: '导出 B站 稿件数据',
          subtitle: '从创作中心导出稿件数据即可自动解析入库。',
          steps: [
            '登录 B站 创作中心',
            '进入「数据中心」→「稿件数据」',
            '导出 CSV / JSON 并保存到本机目录'
          ],
          actionLink: {
            label: '打开 B站 创作中心',
            url: 'https://member.bilibili.com'
          },
          nextLabel: '已导出数据，下一步'
        },
        configStep: {
          title: '配置 B站 数据目录',
          primaryFields: ['accountHandle', 'exportDir'],
          advancedFields: ['platforms', 'useOpenCli', 'openCliArgs'],
          fieldOverrides: {
            accountHandle: { label: 'UP 主昵称', placeholder: '填写你的 B站 昵称', helpText: '' },
            exportDir: {
              label: '导出文件目录（可选）',
              placeholder: '留空默认 my-space/inbox/creator-accounts',
              helpText: ''
            }
          },
          secondaryQuickAction: {
            label: '或直接上传导出文件',
            action: 'import-file'
          }
        }
      },
      {
        id: 'wechat-oa',
        shortLabel: '公众号',
        name: '微信公众号',
        hint: '导出图文阅读与分享数据',
        group: '主流内容平台',
        presetSettings: { platforms: ['wechat-oa'], useOpenCli: false },
        guideStep: {
          title: '导出公众号图文数据',
          subtitle: '从公众平台导出内容分析 CSV 即可自动汇总。',
          steps: [
            '登录微信公众平台',
            '进入「数据」→「内容分析」',
            '导出 CSV 表格并保存到本机目录'
          ],
          actionLink: {
            label: '打开微信公众平台',
            url: 'https://mp.weixin.qq.com'
          },
          nextLabel: '已导出数据，下一步'
        },
        configStep: {
          title: '配置公众号数据目录',
          primaryFields: ['accountHandle', 'exportDir'],
          advancedFields: ['platforms', 'useOpenCli', 'openCliArgs'],
          fieldOverrides: {
            accountHandle: { label: '公众号名称', placeholder: '填写公众号名称', helpText: '' },
            exportDir: {
              label: '导出文件目录（可选）',
              placeholder: '留空默认 my-space/inbox/creator-accounts',
              helpText: ''
            }
          },
          secondaryQuickAction: {
            label: '或直接上传导出文件',
            action: 'import-file'
          }
        }
      },
      {
        id: 'direct-import',
        shortLabel: '上传表格',
        name: '直接上传导出文件',
        hint: '拖入 CSV / JSON 立刻入库',
        group: '快捷与进阶',
        badge: '免配置',
        quickAction: 'import-file'
      },
      {
        id: 'opencli',
        shortLabel: 'OpenCLI',
        name: '本机 OpenCLI 自动拉取',
        hint: '进阶 · 调用本机已登录 opencli',
        group: '快捷与进阶',
        presetSettings: { useOpenCli: true },
        configStep: {
          title: '配置本机 OpenCLI',
          subtitle: '自动调用本机已安装的 opencli 只读拉取本人作品数据。',
          primaryFields: ['accountHandle', 'openCliArgs', 'exportDir'],
          advancedFields: ['platforms', 'useOpenCli']
        }
      }
    ]
  },

  'work-collab': {
    connectorId: 'work-collab',
    cardSummary: '通过官方开放平台只读接入云文档、日程与机器人消息。',
    pickerTitle: '选择协同办公平台',
    pickerSubtitle: '选你使用的办公平台，只展示该平台的开放平台指引。',
    detectActiveEntryId: (settings) => {
      const platform = typeof settings.platform === 'string' ? settings.platform.trim().toLowerCase() : '';
      if (platform === 'feishu') return 'feishu';
      if (platform === 'dingtalk') return 'dingtalk';
      if (platform === 'wecom') {
        return settings.wecomMode === 'enterprise-archive' ? 'wecom-archive' : 'wecom-office';
      }
      return null;
    },
    entries: [
      {
        id: 'feishu',
        shortLabel: '飞书',
        name: '飞书 / Lark',
        hint: '只读同步云文档、日程与群消息',
        group: '常规办公接入',
        badge: '常用',
        presetSettings: { platform: 'feishu', wecomMode: 'standard-office', archiveEndpoint: '' },
        guideStep: {
          title: '创建飞书只读应用',
          subtitle: '仅需只读权限，不修改团队文档或发送消息。',
          steps: [
            '打开飞书开放平台，创建企业自建应用',
            '复制「凭证与基础信息」中的 App ID 与 App Secret',
            '开启云文档与日历只读权限（readonly）并发布版本'
          ],
          actionLink: {
            label: '打开飞书开放平台',
            url: 'https://open.feishu.cn'
          },
          nextLabel: '已拿到凭据，下一步'
        },
        configStep: {
          title: '填写飞书应用凭据',
          primaryFields: ['appId', 'appSecret'],
          advancedFields: [
            'enableDocs',
            'enableCalendar',
            'enableMessages',
            'chatIds',
            'lookbackDays',
            'apiBaseUrl'
          ],
          fieldOverrides: {
            appId: { label: '飞书 App ID', placeholder: 'cli_xxxxxxxxxx' },
            appSecret: { label: '飞书 App Secret', placeholder: '粘贴 App Secret' }
          }
        }
      },
      {
        id: 'dingtalk',
        shortLabel: '钉钉',
        name: '钉钉 DingTalk',
        hint: '只读同步日程与知识库空间',
        group: '常规办公接入',
        presetSettings: { platform: 'dingtalk', wecomMode: 'standard-office', archiveEndpoint: '' },
        guideStep: {
          title: '创建钉钉只读应用',
          subtitle: '在钉钉开放平台创建企业内部应用并开通只读接口。',
          steps: [
            '打开钉钉开放平台 →「应用开发」',
            '创建企业内部应用，复制 Client ID 与 Client Secret',
            '在权限管理中开通日程与文档只读接口'
          ],
          actionLink: {
            label: '打开钉钉开放平台',
            url: 'https://open-dev.dingtalk.com'
          },
          nextLabel: '已拿到凭据，下一步'
        },
        configStep: {
          title: '填写钉钉应用凭据',
          primaryFields: ['appId', 'appSecret'],
          advancedFields: ['enableDocs', 'enableCalendar', 'lookbackDays', 'apiBaseUrl'],
          fieldOverrides: {
            appId: { label: 'Client ID (AppKey)', placeholder: 'dingxxxxxxxxxx' },
            appSecret: { label: 'Client Secret', placeholder: '粘贴 Client Secret' }
          }
        }
      },
      {
        id: 'wecom-office',
        shortLabel: '企业微信',
        name: '企业微信 · 常规办公',
        hint: '微盘文档、日程与机器人收件箱',
        group: '常规办公接入',
        presetSettings: { platform: 'wecom', wecomMode: 'standard-office', archiveEndpoint: '' },
        guideStep: {
          title: '创建企业微信自建应用',
          subtitle: '常规办公模式仅读取微盘文档、日程与机器人收件箱。',
          steps: [
            '打开企业微信开发者中心 / 管理后台',
            '创建一个企业内部自建应用',
            '复制企业 CorpID、应用 Secret（可选 AgentId）'
          ],
          actionLink: {
            label: '打开企业微信开发者中心',
            url: 'https://developer.work.weixin.qq.com'
          },
          nextLabel: '已拿到凭据，下一步'
        },
        configStep: {
          title: '填写企业微信凭据',
          primaryFields: ['appId', 'appSecret', 'agentId'],
          advancedFields: ['enableDocs', 'enableCalendar', 'enableMessages', 'lookbackDays', 'apiBaseUrl'],
          fieldOverrides: {
            appId: { label: '企业 CorpID', placeholder: 'wwxxxxxxxxxx' },
            appSecret: { label: '应用 CorpSecret', placeholder: '粘贴应用 Secret' }
          }
        }
      },
      {
        id: 'wecom-archive',
        shortLabel: '企微会话存档',
        name: '企业微信 · 会话存档',
        hint: '需企业已向腾讯官方付费开通',
        group: '企业高级选配',
        badge: '高级',
        presetSettings: { platform: 'wecom', wecomMode: 'enterprise-archive' },
        guideStep: {
          title: '确认企业会话存档条件',
          subtitle: '仅限已向腾讯官方付费开通「会话内容存档」的企业使用。',
          steps: [
            '确认企业已开通会话内容存档并部署内部只读拉取接口',
            '准备企业 CorpID、应用 Secret、接口地址与超管私钥'
          ],
          actionLink: {
            label: '打开企业微信开发者中心',
            url: 'https://developer.work.weixin.qq.com'
          },
          nextLabel: '条件已具备，下一步'
        },
        configStep: {
          title: '填写企业会话存档凭据',
          primaryFields: ['appId', 'appSecret', 'archiveEndpoint', 'archivePrivateKey'],
          advancedFields: ['agentId', 'apiBaseUrl'],
          fieldOverrides: {
            appId: { label: '企业 CorpID', placeholder: 'wwxxxxxxxxxx' },
            appSecret: { label: '应用 CorpSecret', placeholder: '粘贴应用 Secret' }
          }
        }
      }
    ]
  },

  'chat-stream': {
    connectorId: 'chat-stream',
    cardSummary: '合规沉淀重要聊天与客户沟通纪要，支持粘贴、文件与本机回环。',
    pickerTitle: '选择对话接入方式',
    pickerSubtitle: '选一种最顺手的接入方式，把重要对话沉淀到本地知识库。',
    detectActiveEntryId: (settings) => {
      if (settings.enableWebhook === true) return 'webhook';
      if (typeof settings.watchDir === 'string' && settings.watchDir.trim()) return 'watch-folder';
      return null;
    },
    entries: [
      {
        id: 'quick-paste',
        shortLabel: '粘贴聊天',
        name: '直接粘贴聊天 / 合并转发',
        hint: '复制粘贴即入库，自动识别发言人',
        group: '零配置 · 立刻入库',
        badge: '最快捷',
        quickAction: 'paste-chat'
      },
      {
        id: 'direct-import',
        shortLabel: '导入导出包',
        name: '上传聊天归档文件',
        hint: '支持 JSONL / JSON / CSV / HTML / TXT',
        group: '零配置 · 立刻入库',
        quickAction: 'import-file'
      },
      {
        id: 'watch-folder',
        shortLabel: '投放目录',
        name: '本地投放文件夹',
        hint: '文件放进目录自动增量扫描',
        group: '自动监听通道',
        presetSettings: { enableWebhook: false },
        configStep: {
          title: '配置本地对话投放目录',
          subtitle: '把导出的聊天文件放进目录，后台定时增量入库。',
          primaryFields: ['watchDir'],
          advancedFields: ['defaultChatTitle', 'groupWindowMinutes'],
          fieldOverrides: {
            watchDir: {
              label: '投放文件夹路径（可选）',
              placeholder: '留空默认 my-space/inbox/chat-stream'
            }
          }
        }
      },
      {
        id: 'webhook',
        shortLabel: '本机 Webhook',
        name: '本机 127.0.0.1 Webhook',
        hint: '供脚本 / 快捷指令 / 社区插件推送',
        group: '自动监听通道',
        presetSettings: { enableWebhook: true },
        configStep: {
          title: '配置本机回环 Webhook',
          subtitle: '仅接受本机 127.0.0.1 发来的 HTTP POST 标准 JSON 消息。',
          primaryFields: ['webhookToken'],
          advancedFields: ['watchDir', 'defaultChatTitle', 'groupWindowMinutes']
        }
      }
    ]
  },

  'calendar-bills': {
    connectorId: 'calendar-bills',
    cardSummary: '加密解析微信新版 .xlsx / 支付宝 .csv 账单（同密钥库主密码），并支持 ICS / CalDAV 日程。',
    pickerTitle: '选择日历或账单来源',
    pickerSubtitle: '个人账单使用密钥库主密码本地 AES-256-GCM 加密存储，支持自主开关 AI 读取授权。',
    detectActiveEntryId: (settings) => {
      if (typeof settings.caldavUrl === 'string' && settings.caldavUrl.trim()) return 'caldav';
      if (typeof settings.icsUrls === 'string' && settings.icsUrls.trim()) return 'ics-calendar';
      return null;
    },
    entries: [
      {
        id: 'wechat-bill',
        shortLabel: '微信账单',
        name: '微信支付账单 (.xlsx / .csv)',
        hint: '同密钥库主密码加密入库，自动去重与汇总',
        group: '个人消费账单（本机加密）',
        badge: '常用',
        guideStep: {
          title: '导出微信支付账单',
          subtitle: '在手机微信申请「用于个人对账」账单（支持新版 .xlsx 与 .csv），上传后使用密钥库主密码加密保存。',
          steps: [
            '手机微信 →「我」→「服务」→「钱包」→ 右上角「账单」',
            '点击右上角「常见问题」→「下载账单」→「用于个人对账」',
            '用微信发来的 6 位解压密码解压邮箱压缩包，得到 .xlsx（或 .csv）文件'
          ],
          nextLabel: '已解压账单文件，下一步'
        },
        configStep: {
          title: '加密导入微信账单',
          subtitle: '推荐点击下方按钮直接上传 .xlsx / .csv：将使用与「密钥库」相同的主密码加密存入 bills.enc.json，不落盘明文。',
          primaryFields: ['importDir', 'emitPerTransaction'],
          fieldOverrides: {
            importDir: {
              label: '本地日历目录（可选，账单推荐直接下方加密上传）',
              placeholder: '留空默认 my-space/inbox/calendar-bills',
              helpText: ''
            }
          },
          secondaryQuickAction: {
            label: '直接加密上传微信账单（.xlsx / .csv）',
            action: 'import-file'
          }
        }
      },
      {
        id: 'alipay-bill',
        shortLabel: '支付宝账单',
        name: '支付宝账单 (.csv / .xlsx)',
        hint: '同密钥库主密码加密，自动兼容 GBK 编码',
        group: '个人消费账单（本机加密）',
        guideStep: {
          title: '导出支付宝账单',
          subtitle: '在手机支付宝开具「用于个人对账」的 CSV 流水，上传后使用密钥库主密码加密保存。',
          steps: [
            '手机支付宝 →「我的」→「账单」',
            '点右上角「开具交易流水证明」→「用于个人对账」',
            '下载并解压 .csv 文件后直接上传加密入库'
          ],
          nextLabel: '已导出账单，下一步'
        },
        configStep: {
          title: '加密导入支付宝账单',
          subtitle: '推荐点击下方按钮直接上传 .csv / .xlsx：自动处理 GBK 编码并用密钥库主密码加密保存。',
          primaryFields: ['importDir', 'emitPerTransaction'],
          fieldOverrides: {
            importDir: {
              label: '本地日历目录（可选，账单推荐直接下方加密上传）',
              placeholder: '留空默认 my-space/inbox/calendar-bills',
              helpText: ''
            }
          },
          secondaryQuickAction: {
            label: '直接加密上传支付宝账单（.csv / .xlsx）',
            action: 'import-file'
          }
        }
      },
      {
        id: 'ics-calendar',
        shortLabel: 'ICS 日历',
        name: '日历订阅链接 (ICS)',
        hint: 'Apple / 飞书 / Google 只读链接',
        group: '日程与快捷上传',
        configStep: {
          title: '粘贴只读 ICS 日历链接',
          subtitle: '每行一条 .ics 订阅地址，只读拉取近期日程。',
          primaryFields: ['icsUrls'],
          advancedFields: ['importDir'],
          secondaryQuickAction: {
            label: '或直接上传本地 .ics 文件',
            action: 'import-file'
          }
        }
      },
      {
        id: 'caldav',
        shortLabel: 'CalDAV',
        name: 'CalDAV 日历 (iCloud 等)',
        hint: '通过应用专用密码只读同步',
        group: '日程与快捷上传',
        guideStep: {
          title: '获取 CalDAV 专用密码',
          subtitle: '以 iCloud 为例，请先生成 App 专用密码（非账号登录密码）。',
          steps: [
            '打开 Apple 账号管理页面',
            '进入「登录与安全」→「App 专用密码」',
            '生成一个专用密码并复制'
          ],
          actionLink: {
            label: '打开 Apple 账号页面',
            url: 'https://account.apple.com'
          },
          nextLabel: '已拿到专用密码，下一步'
        },
        configStep: {
          title: '填写 CalDAV 连接信息',
          primaryFields: ['caldavUrl', 'caldavUsername', 'caldavPassword']
        }
      },
      {
        id: 'direct-import',
        shortLabel: '上传账单/日历',
        name: '直接上传 .xlsx / .csv / .ics 文件',
        hint: '账单同密钥库主密码加密入库，日历免配目录',
        group: '日程与快捷上传',
        badge: '推荐',
        quickAction: 'import-file'
      }
    ]
  }
};

export function getConnectorEntrySpec(connectorId: string): ConnectorEntrySpec | null {
  return CONNECTOR_ENTRY_SPECS[connectorId] ?? null;
}

export function findConnectorSubEntry(
  connectorId: string,
  entryId: string | null | undefined
): ConnectorSubEntry | null {
  if (!entryId) return null;
  const spec = CONNECTOR_ENTRY_SPECS[connectorId];
  if (!spec) return null;
  return spec.entries.find((e) => e.id === entryId) ?? null;
}

export function detectConfiguredSubEntry(
  connectorId: string,
  configured: boolean,
  settings: Record<string, unknown>
): ConnectorSubEntry | null {
  if (!configured) return null;
  const spec = CONNECTOR_ENTRY_SPECS[connectorId];
  if (!spec?.detectActiveEntryId) return null;
  const id = spec.detectActiveEntryId(settings);
  return id ? spec.entries.find((e) => e.id === id) ?? null : null;
}
