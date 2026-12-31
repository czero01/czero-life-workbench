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
        title: '已关联飞书同步应用',
        instructions: [
          `默认私聊发给「${ctx.userName ?? '本人'}」（${ctx.appId ?? '已绑定'}），直接点「下一步」。`
        ],
        link: { label: '前往同步与访问', href: '#feishu-sync' }
      }
    : ctx?.hasAppCredentials && !ctx?.hasOpenId
      ? {
          label: '关联应用',
          title: '先授权飞书账号',
          instructions: ['前往「同步与访问」完成授权以读取本人接收 ID，或改用群机器人。'],
          link: { label: '前往同步与访问', href: '#feishu-sync' },
          ...(ctx.onSwitchToWebhook
            ? { secondaryAction: { label: '改用群机器人', onClick: ctx.onSwitchToWebhook } }
            : {})
        }
      : {
          label: '关联应用',
          title: '先在「同步与访问」连接飞书',
          instructions: ['私聊需复用飞书同步应用；想免配置可直接改用「群机器人」。'],
          link: { label: '前往同步与访问', href: '#feishu-sync' },
          ...(ctx?.onSwitchToWebhook
            ? { secondaryAction: { label: '改用群机器人', onClick: ctx.onSwitchToWebhook } }
            : {})
        };

  return {
    steps: [
      step1,
      {
        label: '添加机器人',
        title: '添加「机器人」能力',
        instructions: [
          '打开「添加应用能力」，给「机器人」点「+ 添加」（已添加直接点下一步）。'
        ],
        diagrams: [
          {
            title: '① 添加机器人',
            src: '/feishu-guide/notify-capability.jpg',
            alt: '飞书后台添加应用能力页面，右侧第一张卡片为机器人',
            caption: '点「机器人」卡片的「+ 添加」（已添加会显示「配置」）。'
          },
          {
            title: '② 确认已开启',
            src: '/feishu-guide/notify-bot.jpg',
            alt: '飞书后台左侧应用能力下出现机器人页面',
            caption: '左侧出现「机器人」即可，下方无需额外配置。'
          }
        ],
        link: {
          label: ctx?.consoleUrl ? '打开添加应用能力' : '打开飞书开放平台',
          href: capabilityUrl
        }
      },
      {
        label: '开通权限',
        title: '开通发消息权限',
        instructions: [
          '点「开通权限」→ 在左侧「应用身份权限」搜索并勾选下方权限（免审），点确认开通。'
        ],
        copy: {
          label: '应用身份权限',
          value: 'im:message:send_as_bot',
          hint: '以应用的身份发消息 · 免审'
        },
        diagrams: [
          {
            title: '① 点「开通权限」',
            src: '/feishu-guide/notify-auth-entry.jpg',
            alt: '飞书后台权限管理页面中的蓝色开通权限按钮',
            caption: '开发配置 → 权限管理 → 蓝色「开通权限」。'
          },
          {
            title: '② 勾选并确认开通',
            src: '/feishu-guide/notify-auth-scope.jpg',
            alt: '开通权限抽屉中应用身份权限下勾选 im:message:send_as_bot 并点击确认开通权限',
            caption: '在「应用身份权限」勾选后点「确认开通权限」。'
          }
        ],
        link: {
          label: ctx?.consoleUrl ? '前往权限管理' : '打开飞书开放平台',
          href: authUrl
        }
      },
      {
        label: '发布版本',
        title: '发布新版本生效',
        instructions: [
          '进入「创建版本」，版本号加一位（如 1.0.1），保存并「申请线上发布」。'
        ],
        diagrams: [
          {
            title: '① 创建并发布',
            src: '/feishu-guide/version.jpg',
            alt: '飞书版本管理与发布表单',
            caption: '填写更高版本号与更新说明，确认可用范围含自己后提交。'
          },
          {
            title: '② 确认已生效',
            src: '/feishu-guide/published.jpg',
            alt: '飞书应用后台顶部显示绿色已启用和当前修改均已发布',
            caption: '顶部显示绿色「当前修改均已发布」即生效。'
          }
        ],
        link: {
          label: ctx?.consoleUrl ? '前往创建版本' : '打开飞书开放平台',
          href: versionUrl
        }
      },
      {
        label: '验证通知',
        title: '开启推送并测试',
        instructions: [
          '打开右上角「启用飞书推送」，点底部「保存并发送测试」验证。'
        ],
        diagrams: [
          {
            title: '测试成功示例',
            src: '/feishu-guide/notify-test-received.jpg',
            alt: '飞书 C-Zero 工作台机器人私聊收到 C-Zero LifeOS 多端通知测试卡片',
            caption: '飞书收到机器人发来的测试卡片即配置完成。'
          }
        ]
      }
    ],
    help:
      '报 99991672：确认开通「应用身份权限」im:message:send_as_bot 且已发布新版本；报 230006：检查机器人能力是否已发布；报 230027：检查可用范围是否包含自己。'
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
        title: '进入飞书群机器人设置',
        instructions: [
          '打开目标群聊（或自建提醒群），点右上角「… → 设置 → 群机器人 → 添加机器人」。'
        ],
        link: { label: '飞书图文指南', href: 'https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN' }
      },
      {
        label: '添加机器人',
        title: '创建「自定义机器人」',
        instructions: [
          '选择「自定义机器人」添加后复制 Webhook 地址；如需加签可勾选「签名校验」并复制密钥。'
        ],
        field: { id: 'ntf-feishu-webhook', label: '去填 Webhook 地址' }
      },
      {
        label: '填写地址',
        title: '粘贴到下方输入框',
        instructions: [
          '填入 Webhook 地址（必填）；仅勾选「签名校验」时填加签密钥，否则留空。'
        ],
        field: { id: 'ntf-feishu-webhook', label: '去填机器人地址' }
      },
      testStep('飞书群聊', '启用飞书推送')
    ],
    help: '19021 签名错误：未勾选签名校验请清空加签密钥；19024：请关闭自定义关键词限制。'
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
