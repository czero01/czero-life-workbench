import { ArrowRight, ArrowUpRight, BookOpen, Check, ChevronDown, CircleHelp, Copy, Info, X, ZoomIn } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import type { NotificationChannelId } from '../../../notifications/types.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';

export type GuidedChannel = Exclude<NotificationChannelId, 'browser' | 'desktop'>;
export type GuideId = GuidedChannel | 'feishu-app';
export interface GuidePosition {
  step: number;
  expanded: boolean;
}

export interface FeishuGuideContext {
  available: boolean;
  hasAppCredentials: boolean;
  hasOpenId: boolean;
  appId: string | null;
  userName: string | null;
  openIdMasked: string | null;
  consoleUrl: string | null;
  onSwitchToWebhook?: () => void;
}

interface StepDiagram {
  title: string;
  src: string;
  alt: string;
  caption: string;
}

interface Step {
  label: string;
  title: string;
  instructions: string[];
  completed?: boolean;
  callout?: string;
  copy?: { label: string; value: string; hint?: string };
  diagrams?: StepDiagram[];
  link?: { label: string; href: string; scan?: boolean };
  secondaryAction?: { label: string; onClick: () => void };
  field?: { id: string; label: string };
}

interface Guide {
  steps: Step[];
  help: string;
}

const BARK_STORE = 'https://apps.apple.com/cn/app/id1403753865';
const NTFY_INSTALL = 'https://docs.ntfy.sh/subscribe/phone/';
const WEBHOOK = 'Webhook 是机器人收消息的专属网址。请复制完整地址，只粘贴到工作台，不要发到群里。';
const GROUP_NOTICE = '群里的所有人都能看到测试和后续提醒。请先确认群成员适合接收这些内容。';

function testStep(destination: string, switchName: string): Step {
  return {
    label: '验证通知',
    title: '打开推送开关，发送一条测试消息',
    instructions: [
      '打开本页的「' + switchName + '」，再点下方「保存并发送测试」。这次只测试当前通道。',
      '在' + destination + '找到「C-Zero LifeOS 多端通知测试」，就说明收到了。日常使用还要打开页顶的「自动通知」，并保持工作台服务运行。'
    ]
  };
}

function buildFeishuAppGuide(ctx?: FeishuGuideContext): Guide {
  const capabilityUrl = ctx?.consoleUrl
    ? `${ctx.consoleUrl}/capability`
    : 'https://open.feishu.cn/app';
  const authUrl = ctx?.consoleUrl ? `${ctx.consoleUrl}/auth` : 'https://open.feishu.cn/app';
  const versionUrl = ctx?.consoleUrl ? `${ctx.consoleUrl}/version/create` : 'https://open.feishu.cn/app';

  const step1: Step = ctx?.available
    ? {
        label: '关联应用',
        completed: true,
        title: '已完成：已自动复用飞书云同步应用',
        instructions: [
          `工作台已读取你的飞书同步应用（${ctx.appId ?? '已绑定'}），默认私聊发给「${ctx.userName ?? '本人'}」（${ctx.openIdMasked ?? 'open_id 已就绪'}）。`,
          '无需重复填写 App ID / App Secret；直接点「下一步」去飞书后台补开机器人和发消息权限即可。如需更换飞书账号或应用，可前往「同步与访问」调整。'
        ],
        link: { label: '前往同步与访问', href: '#feishu-sync' }
      }
    : ctx?.hasAppCredentials && !ctx?.hasOpenId
      ? {
          label: '关联应用',
          title: '先完成飞书账号授权，读取默认接收人',
          instructions: [
            `已检测到飞书同步应用的 App ID（${ctx.appId ?? '已保存'}），但尚未授权飞书账号，工作台还不知道要私聊发给谁。`,
            '请前往「同步与访问」完成一次飞书授权（或在下方「高级设置」手动填接收人 ID）。如果不想配置开放平台应用，也可改用群机器人。'
          ],
          link: { label: '前往同步与访问', href: '#feishu-sync' },
          ...(ctx.onSwitchToWebhook
            ? { secondaryAction: { label: '改用群机器人（更简单）', onClick: ctx.onSwitchToWebhook } }
            : {})
        }
      : {
          label: '关联应用',
          title: '先在「同步与访问」连接一次飞书应用',
          instructions: [
            '「私聊自己」会直接复用飞书云空间同步里的应用凭证与本人账号。请先点下方「前往同步与访问」，按页面指引创建飞书应用并完成授权，再回到这里继续。',
            '如果只想快速收到飞书提醒、不想配置应用权限与发布审核，建议直接切换「发到群聊 · 群机器人」。'
          ],
          link: { label: '前往同步与访问', href: '#feishu-sync' },
          ...(ctx?.onSwitchToWebhook
            ? { secondaryAction: { label: '改用群机器人（更简单）', onClick: ctx.onSwitchToWebhook } }
            : {})
        };

  return {
    steps: [
      step1,
      {
        label: '添加机器人',
        title: '在飞书应用后台添加「机器人」能力',
        instructions: [
          '1. 点下方「打开添加应用能力」，确认页面对应你的飞书同步应用。',
          '2. 在「按能力添加」列表中找到第一个「机器人」卡片点「+ 添加」（已添加会显示「配置」，左侧菜单会出现「机器人」）；机器人页里的回调和菜单均无需设置，直接点「下一步」。'
        ],
        diagrams: [
          {
            title: '① 添加「机器人」能力',
            src: '/feishu-guide/notify-capability.jpg',
            alt: '飞书后台添加应用能力页面，左侧选中添加应用能力，右侧第一张卡片为机器人',
            caption: '在「添加应用能力」找到「机器人」卡片点「+ 添加」（已添加会显示「配置」）。'
          },
          {
            title: '② 确认机器人能力已开启',
            src: '/feishu-guide/notify-bot.jpg',
            alt: '飞书后台左侧应用能力下出现机器人页面，提示请在权限管理面板中开通发消息权限',
            caption: '左侧出现「机器人」即可，下方回调与自定义菜单无需改动，接着去开通权限。'
          }
        ],
        link: {
          label: ctx?.consoleUrl ? '打开添加应用能力' : '打开飞书开放平台',
          href: capabilityUrl
        }
      },
      {
        label: '开通权限',
        title: '开通应用身份权限：以应用的身份发消息',
        callout:
          '注意区分权限标签：请保持在左侧「应用身份权限（tenant_access_token）」下搜索，不要切到配置云同步时用的「用户身份权限」。该权限为免审权限。',
        instructions: [
          '1. 点下方「前往权限管理」，点击列表上方的蓝色「开通权限」按钮。',
          '2. 复制下方权限名粘贴到搜索框，勾选「以应用的身份发消息（免审权限）」，点右下角「确认开通权限」。'
        ],
        copy: {
          label: '应用身份权限',
          value: 'im:message:send_as_bot',
          hint: '以应用的身份发消息 · 免审权限'
        },
        diagrams: [
          {
            title: '① 进入权限管理并点「开通权限」',
            src: '/feishu-guide/notify-auth-entry.jpg',
            alt: '飞书后台左侧开发配置下选择权限管理，点击批量处理左侧的蓝色开通权限按钮',
            caption: '左侧「开发配置 → 权限管理」，点蓝色「开通权限」按钮打开权限抽屉。'
          },
          {
            title: '② 搜索并勾选 im:message:send_as_bot',
            src: '/feishu-guide/notify-auth-scope.jpg',
            alt: '开通权限抽屉中选中应用身份权限，搜索 im:message:send_as_bot，勾选以应用的身份发消息并点击确认开通权限',
            caption: '保持「应用身份权限」，勾选「以应用的身份发消息」，点右下角「确认开通权限」。'
          }
        ],
        link: {
          label: ctx?.consoleUrl ? '前往权限管理' : '打开飞书开放平台',
          href: authUrl
        }
      },
      {
        label: '发布版本',
        title: '创建新版本并发布上线，权限才会生效',
        callout:
          '最常见踩坑：即使 im:message:send_as_bot 是免审权限、且之前云同步发布过 1.0.0，新增机器人和权限后仍必须创建更高版本号（如 1.0.1）并发布，否则测试仍会报 99991672。',
        instructions: [
          '1. 点下方「前往创建版本」（或飞书页面顶部黄色提示栏的「创建版本」），将版本号调高一位（如 1.0.1），更新说明填「开启机器人通知」，确认「可用范围」包含你自己，点「保存」。',
          '2. 点右上角「申请线上发布」。如提示需要审核，等管理员通过且页面顶部显示绿色「当前修改均已发布」。'
        ],
        diagrams: [
          {
            title: '① 创建更高版本号与更新说明',
            src: '/feishu-guide/version.jpg',
            alt: '飞书版本管理与发布中填写应用版本号与更新说明表单',
            caption: '版本号需高于已发布版本（例如 1.0.1），确认可用范围包含自己后保存并申请线上发布。'
          },
          {
            title: '② 确认顶部显示「当前修改均已发布」',
            src: '/feishu-guide/published.jpg',
            alt: '飞书应用后台顶部显示绿色已启用和当前修改均已发布状态栏',
            caption: '看到顶部绿色「已启用」与「当前修改均已发布」即生效，回到工作台发送测试。'
          }
        ],
        link: {
          label: ctx?.consoleUrl ? '前往创建版本' : '打开飞书开放平台',
          href: versionUrl
        }
      },
      {
        label: '验证通知',
        title: '打开飞书推送开关，发送一条私聊测试',
        instructions: [
          '1. 打开本页右上角「启用飞书推送」。发给自己时无需展开填写下方「高级设置」。',
          '2. 点底部「保存并发送测试」，在飞书消息列表中收到该应用机器人发来的「C-Zero LifeOS 多端通知测试」卡片即配置成功。日常自动提醒还需保持页顶的「自动通知」开启。'
        ]
      }
    ],
    help:
      '测试报 99991672 时：请核对开通的是「应用身份权限」下的 im:message:send_as_bot（不是用户身份权限），并确认已创建新版本且发布为「当前修改均已发布」。报 230006 时请检查是否已添加「机器人」能力并发布；报 230027 时请确认版本「可用范围」包含自己。'
  };
}

const staticGuides: Record<GuidedChannel, Guide> = {
  bark: {
    steps: [
      {
        label: '安装 Bark',
        title: '在接收提醒的 iPhone 或 iPad 上安装 Bark',
        instructions: [
          '点下方链接进入 App Store，也可以用手机扫描电脑上的二维码。找到 Bark 后点「获取」。',
          '安装后打开 Bark。看到通知权限弹窗时选「允许」。'
        ],
        link: { label: '在 App Store 查看', href: BARK_STORE, scan: true }
      },
      {
        label: '复制地址',
        title: '在 Bark 首页复制推送地址或使用示例',
        instructions: [
          '找到以 https://api.day.app/ 开头的推送地址或 curl 使用示例，点旁边的复制按钮即可。无论复制的是完整地址还是 curl 命令，工作台都会自动解析。',
          '如果工作台在 Mac 上，可用通用剪贴板粘贴，或通过隔空投送传给自己。任何拿到地址的人都能向你的设备推送消息。'
        ]
      },
      {
        label: '填入地址',
        title: '把复制的内容直接粘贴到下方第一个输入框',
        instructions: [
          '在「Bark 推送地址或 Device Key」中粘贴，输入框会直接显示内容并在下方展示识别出的服务器与 Device Key，方便核对是否复制正确。',
          '请保留网址中域名后面的字符。只填 https://api.day.app 无法定位设备。提醒强度、分组和铃声先用默认值。'
        ],
        field: { id: 'ntf-bark-key', label: '去填推送地址' }
      },
      testStep('这台设备的通知中心', '启用 Bark 推送')
    ],
    help: '在设备的「设置 → 通知 → Bark」中允许通知，再检查专注模式。如果换过手机或重置过密钥，请从当前设备重新复制地址。'
  },
  ntfy: {
    steps: [
      {
        label: '安装 ntfy',
        title: '先在接收消息的手机上打开 ntfy',
        instructions: [
          '点下方链接或扫描电脑上的二维码，按手机系统选择 Google Play、F-Droid 或 App Store 安装 ntfy。',
          '打开应用并允许通知。用默认公共服务器时，可以先不注册账号。'
        ],
        link: { label: '打开手机下载页', href: NTFY_INSTALL, scan: true }
      },
      {
        label: '生成频道',
        title: '在工作台生成一个随机频道名',
        instructions: [
          '点下方「生成随机频道名」，再点「复制频道名」。Topic 就是频道名，手机和工作台要填写同一个名字。',
          '已有频道可以直接填写。公共服务器上，知道名称的人也能订阅，请别公开分享或发送敏感内容。'
        ],
        field: { id: 'ntf-generate-topic', label: '去生成频道名' }
      },
      {
        label: '手机订阅',
        title: '把刚才的频道名填进手机里的 ntfy',
        instructions: [
          '在手机 ntfy 里点「＋」添加订阅，把频道名粘贴或输入到 Topic 栏。只填名称，不要带 https://ntfy.sh/。',
          '选择与工作台相同的服务器，默认是 ntfy.sh。点「订阅」或 Subscribe，回到首页确认列表中有这个频道。'
        ],
        field: { id: 'ntf-ntfy-topic', label: '核对频道名' }
      },
      testStep('手机上的 ntfy 频道', '启用 ntfy 推送')
    ],
    help: '先打开手机频道查看消息。若列表为空，核对服务器和频道名的大小写，重新生成后要重新订阅。若有消息却没弹窗，请允许通知和后台运行，安卓设备还可检查即时投递设置。'
  },
  feishu: {
    steps: [
      {
        label: '选择群聊',
        title: '在飞书打开要接收提醒的群聊',
        instructions: [
          '可以发到工作群，也可以自己建一个专属提醒群（无需开发者权限或应用审核）。群内所有成员都能看到通知，请先确认成员合适。',
          '打开该群聊，点击右上角「…」，依次进入「设置 → 群机器人 → 添加机器人」。'
        ],
        link: { label: '飞书图文指南', href: 'https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN' }
      },
      {
        label: '添加机器人',
        title: '添加「自定义机器人」并复制 Webhook 地址',
        instructions: [
          '1. 选择「自定义机器人」，取一个容易认出的名字（如「工作台提醒」），点「添加」。',
          '2. 复制生成的 Webhook 地址（以 https://open.feishu.cn/open-apis/bot/v2/hook/ 开头），这是必填项。',
          '3. 安全设置（选填）：建议勾选「签名校验」并顺手复制密钥；如果不需要加签，保持默认不勾选直接点「完成」。'
        ],
        callout:
          '安全项提示：工作台原生支持「签名校验」；不建议开启「自定义关键词」，否则不包含该词的日常提醒会被飞书拦截。',
        field: { id: 'ntf-feishu-webhook', label: '去填 Webhook 地址' }
      },
      {
        label: '填写地址',
        title: '回到工作台，粘贴 Webhook 地址',
        instructions: [
          WEBHOOK,
          '把地址贴到下方「飞书群机器人 Webhook URL（必填）」。只有上一步勾选了「签名校验」时，才把密钥填到「加签密钥（选填）」；没勾选请保持留空。'
        ],
        field: { id: 'ntf-feishu-webhook', label: '去填机器人地址' }
      },
      testStep('飞书群聊', '启用飞书推送')
    ],
    help: '找不到「群机器人」入口时，请群主检查添加机器人权限。若测试提示签名错误（19021）：飞书未勾选「签名校验」请清空「加签密钥」，已勾选请重新复制。若提示关键词不匹配（19024），请关闭关键词限制。'
  },
  wecom: {
    steps: [
      {
        label: '选择群聊',
        title: '在企业微信电脑版选择一个内部群',
        instructions: [
          GROUP_NOTICE,
          '在左侧会话列表里右键点击群名，选「管理聊天信息」。在右侧找到「消息推送」，旧版可能显示「添加群机器人」。'
        ],
        link: { label: '查看企业微信操作图解', href: 'https://cloud.tencent.com/document/product/1759/128391' }
      },
      {
        label: '添加推送',
        title: '创建一个专门接收提醒的机器人',
        instructions: [
          '点「自定义消息推送」。如果直接进入创建页面，继续填写即可。按提示设置头像、名称和简介，例如「工作台提醒」。',
          '复制页面上的 Webhook 地址并点「保存」。如果保存后才显示地址，在成功页面复制。'
        ]
      },
      {
        label: '填写地址',
        title: '将完整地址粘贴到工作台',
        instructions: [
          WEBHOOK,
          '填入「企业微信群机器人 Webhook URL」，保留末尾 key= 后的全部字符。这里无需填写企业 ID 或应用密钥。'
        ],
        field: { id: 'ntf-wecom-webhook', label: '去填机器人地址' }
      },
      testStep('企业微信群聊', '启用企微推送')
    ],
    help: '没有入口时，请群主确认这是内部群并检查机器人权限。已有机器人的地址通常只有创建者能看到，可请创建者在群成员列表下方查看机器人卡片。'
  },
  dingtalk: {
    steps: [
      {
        label: '选择群聊',
        title: '在钉钉电脑版找到群机器人',
        instructions: [
          GROUP_NOTICE,
          '打开群聊，从右上角进入「群设置 → 机器人」（部分版本叫「智能群助手」）。选择「添加机器人」，在列表或齿轮设置里找「自定义」。'
        ],
        link: { label: '查看钉钉操作图解', href: 'https://cloud.tencent.com/document/product/1759/128392' }
      },
      {
        label: '设置安全项',
        title: '给机器人取名，再选择验证方式',
        instructions: [
          '选「自定义机器人 → 添加」，输入名称。推荐选择「加签」，复制以 SEC 开头的整串密钥，粘贴到下方「加签密钥」。',
          '如果选了「自定义关键词」，在钉钉和工作台都填同一个词，例如「工作台」。没选的项目留空，最后在钉钉点「完成」。'
        ],
        field: { id: 'ntf-dingtalk-secret', label: '去填安全项' }
      },
      {
        label: '填写地址',
        title: '复制钉钉生成的 Webhook 地址',
        instructions: [
          WEBHOOK,
          '粘贴到「钉钉群机器人 Webhook URL」，保留 access_token= 后的全部字符。地址和 SEC 密钥要分开填写。'
        ],
        field: { id: 'ntf-dingtalk-webhook', label: '去填机器人地址' }
      },
      testStep('钉钉群聊', '启用钉钉推送')
    ],
    help: '部分账号没有新建自定义机器人的入口。请群主确认是否有可用的群机器人 Webhook，或改用其他通道。若验证失败，检查密钥和关键词是否与机器人设置一致。'
  }
};

// Only public install links go into the locally rendered QR code.
function InstallCode({ href }: { href: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    if (!node || !window.CanvasRenderingContext2D) return;
    let disposed = false;
    void import('qrcode').then(({ default: qr }) => {
      if (!disposed) return qr.toCanvas(node, href, { width: 192, margin: 3 });
    }).catch(() => { node.hidden = true; });
    return () => { disposed = true; };
  }, [href]);
  return <canvas ref={canvas} width={192} height={192} role="img" aria-label="手机扫码打开下载页" />;
}

function GuideCopyRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 2200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <div className="ntf-guide-copy">
      <div className="ntf-guide-copy-meta">
        <span className="ntf-guide-copy-label">{label}</span>
        {hint && <span className="ntf-guide-copy-hint">{hint}</span>}
      </div>
      <div className="ntf-guide-copy-bar">
        <code className="cz-mono-num">{value}</code>
        <button
          type="button"
          className="ntf-guide-copy-btn"
          aria-label={`复制 ${value}`}
          onClick={async () => {
            const ok = await copyTextToClipboard(value);
            setCopied(ok ? 'ok' : 'fail');
          }}
        >
          {copied === 'ok' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          <span>{copied === 'ok' ? '已复制' : copied === 'fail' ? '请手动复制' : '复制'}</span>
        </button>
      </div>
    </div>
  );
}

function GuideDiagramCard({ diagram }: { diagram: StepDiagram }) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  return (
    <figure className="ntf-guide-diagram-card">
      <button
        type="button"
        className="ntf-guide-diagram-trigger"
        aria-label={`放大查看${diagram.title}`}
        aria-haspopup="dialog"
        onClick={() => dialogRef.current?.showModal?.()}
      >
        <span className="ntf-guide-diagram-head">
          <span>{diagram.title}</span>
          <span className="ntf-guide-diagram-zoom">
            <ZoomIn size={13} aria-hidden="true" />
            放大查看
          </span>
        </span>
        <span className="ntf-guide-diagram-frame">
          <img src={diagram.src} alt={diagram.alt} loading="lazy" />
        </span>
      </button>
      <figcaption>{diagram.caption}</figcaption>
      <dialog
        ref={dialogRef}
        className="ntf-guide-lightbox"
        aria-label={`${diagram.title}大图`}
        onClick={(event) => {
          if (event.target === event.currentTarget) dialogRef.current?.close?.();
        }}
      >
        <div className="ntf-guide-lightbox-head">
          <span>{diagram.title}</span>
          <button
            type="button"
            className="ntf-guide-lightbox-close"
            aria-label="关闭图解大图"
            onClick={() => dialogRef.current?.close?.()}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="ntf-guide-lightbox-body">
          <img src={diagram.src} alt={diagram.alt} />
        </div>
        <p className="ntf-guide-lightbox-caption">{diagram.caption}</p>
      </dialog>
    </figure>
  );
}

interface Props {
  id: GuideId;
  position: GuidePosition;
  onChange: (position: GuidePosition) => void;
  enabled: boolean;
  missing?: string;
  feishuContext?: FeishuGuideContext;
}

function focusControl(control?: HTMLElement | null) {
  control?.focus({ preventScroll: true });
  control?.scrollIntoView?.({ block: 'center' });
}

export function NotificationSetupGuide({
  id,
  position,
  onChange,
  enabled,
  missing,
  feishuContext
}: Props) {
  const guide = id === 'feishu-app' ? buildFeishuAppGuide(feishuContext) : staticGuides[id];
  const { expanded } = position;
  const step = Math.min(Math.max(0, position.step), guide.steps.length - 1);
  const current = guide.steps[step];
  const last = step === guide.steps.length - 1;
  const { field } = current;

  return (
    <section
      className="ntf-guide"
      aria-label="新手设置指引"
      style={{ '--guide-steps': guide.steps.length } as React.CSSProperties}
    >
      <button
        className="ntf-guide-toggle"
        type="button"
        aria-expanded={expanded}
        onClick={() => onChange({ step, expanded: !expanded })}
      >
        <BookOpen size={16} aria-hidden="true" />
        设置指引
        <span>第 {step + 1} 步，共 {guide.steps.length} 步</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {expanded && (
        <>
          <nav aria-label="设置步骤">
            {guide.steps.map(({ label, completed }, index) => (
              <button
                key={label}
                type="button"
                className={completed ? 'is-completed' : undefined}
                aria-current={step === index ? 'step' : undefined}
                onClick={() => onChange({ step: index, expanded })}
              >
                <span>
                  {completed && step !== index ? <Check size={13} aria-hidden="true" /> : index + 1}
                </span>
                {label}
              </button>
            ))}
          </nav>
          <div className="ntf-guide-body" aria-live="polite">
            <div className="ntf-guide-content">
              <h5>{current.title}</h5>
              {current.instructions.map((instruction) => <p key={instruction}>{instruction}</p>)}
              {current.callout && (
                <div className="ntf-guide-callout" role="note">
                  <Info size={14} aria-hidden="true" />
                  <span>{current.callout}</span>
                </div>
              )}
              {current.copy && (
                <GuideCopyRow
                  label={current.copy.label}
                  value={current.copy.value}
                  hint={current.copy.hint}
                />
              )}
              {current.diagrams && current.diagrams.length > 0 && (
                <div
                  className={`ntf-guide-diagrams${current.diagrams.length === 1 ? ' is-single' : ''}`}
                  aria-label="步骤图解"
                >
                  {current.diagrams.map((diagram) => (
                    <GuideDiagramCard key={diagram.src} diagram={diagram} />
                  ))}
                </div>
              )}
            </div>
            {current.link?.scan && <InstallCode href={current.link.href} />}
          </div>
          <div className="ntf-guide-actions">
            {current.link && (
              <a
                href={current.link.href}
                target={current.link.href.startsWith('#') ? undefined : '_blank'}
                rel="noreferrer"
              >
                {current.link.label}
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            )}
            {current.secondaryAction && (
              <button
                type="button"
                className="ntf-guide-secondary"
                onClick={current.secondaryAction.onClick}
              >
                {current.secondaryAction.label}
              </button>
            )}
            {field && (
              <button type="button" onClick={() => focusControl(document.getElementById(field.id))}>
                {field.label}
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            )}
            {step > 0 && (
              <button
                type="button"
                className="ntf-guide-back"
                onClick={() => onChange({ step: step - 1, expanded })}
              >
                上一步
              </button>
            )}
            {!last ? (
              <button
                type="button"
                className="ntf-guide-next"
                onClick={() => onChange({ step: step + 1, expanded })}
              >
                下一步
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="ntf-guide-next"
                onClick={(event) => {
                  const card = event.currentTarget.closest('.cz-ntf-card');
                  const target = missing
                    ? document.getElementById(missing)
                    : card?.querySelector<HTMLElement>(
                        enabled ? '.cz-ntf-actions-row .is-primary' : '.cz-ntf-card-head input'
                      );
                  focusControl(target);
                }}
              >
                {missing ? '补全配置' : enabled ? '去测试' : '找到开关'}
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </>
      )}
      <details className="ntf-guide-help" key={id}>
        <summary><CircleHelp size={14} aria-hidden="true" />找不到入口或没收到消息？</summary>
        <p>{guide.help}</p>
      </details>
    </section>
  );
}
