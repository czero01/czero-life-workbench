import { ArrowRight, ArrowUpRight, ChevronDown, CircleHelp, BookOpen } from 'lucide-react';
import React, { useEffect, useRef } from 'react';
import type { NotificationChannelId } from '../../../notifications/types.js';

export type GuidedChannel = Exclude<NotificationChannelId, 'browser' | 'desktop'>;
export type GuideId = GuidedChannel | 'feishu-app';
export interface GuidePosition {
  step: number;
  expanded: boolean;
}

interface Step {
  label: string;
  title: string;
  instructions: string[];
  link?: { label: string; href: string; scan?: boolean };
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

const guides: Record<GuideId, Guide> = {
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
        title: '在飞书电脑版打开要接收提醒的群',
        instructions: [
          GROUP_NOTICE,
          '点击群聊右上角的「…」，在「设置」中找「群机器人」，然后点「添加机器人」。'
        ],
        link: { label: '飞书图文指南', href: 'https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN' }
      },
      {
        label: '添加机器人',
        title: '选择「自定义机器人」并为它命名',
        instructions: [
          '点「添加」，取一个容易认出的名字，例如「工作台提醒」，确认添加到当前群。',
          '在安全设置中建议勾选「签名校验」，将显示的密钥复制到下方「加签密钥」。保存机器人设置，再复制生成的 Webhook 地址。'
        ],
        field: { id: 'ntf-feishu-secret', label: '去填加签密钥' }
      },
      {
        label: '填写地址',
        title: '回到工作台，填入机器人的收信地址',
        instructions: [
          WEBHOOK,
          '把地址贴到「飞书群机器人 Webhook URL」。如果开启了签名校验，再确认「加签密钥」中填的是同一机器人的密钥。'
        ],
        field: { id: 'ntf-feishu-webhook', label: '去填机器人地址' }
      },
      testStep('飞书群聊', '启用飞书推送')
    ],
    help: '找不到「群机器人」时，请群主检查添加权限。若提示签名错误，重新复制密钥。如果机器人设置了关键词或 IP 白名单，请确认测试消息符合该群的安全要求。'
  },
  'feishu-app': {
    steps: [
      {
        label: '关联账号',
        title: '确认飞书已连接到工作台',
        instructions: [
          '下方显示「默认接收人」时，先核对是不是你自己。若尚未连接，请进入「同步与访问」，按页面提示创建应用、填入凭证并完成授权。',
          '授权后回到「通知 → 飞书」，选择「复用飞书同步应用」。如果只想发给群聊，可直接选择「群机器人」。'
        ],
        link: { label: '前往同步与访问', href: '#feishu-sync' }
      },
      {
        label: '开启机器人',
        title: '给已关联的应用添加发消息的能力',
        instructions: [
          '点下方「打开该飞书应用后台」，核对应用名称。在左侧「添加应用能力」中找到「机器人」，点「添加」。',
          '进入「权限管理」，在应用身份权限中搜索 im:message:send_as_bot，开通「以应用的身份发消息」。'
        ]
      },
      {
        label: '发布应用',
        title: '让新增的机器人权限生效',
        instructions: [
          '在飞书应用后台打开「版本管理与发布」，创建版本，填写更新说明，确认可用范围包含自己，提交发布。需要审核时请等管理员通过。',
          '回到这里，打开「启用飞书推送」。发给自己时把「自定义接收人 / 群 ID」留空，ID 类型选「本人私聊」。'
        ]
      },
      testStep('飞书的机器人会话', '启用飞书推送')
    ],
    help: '检查应用版本是否已发布、可用范围是否包含接收人，以及发消息权限是否已批准。若没有默认接收人，请回到「同步与访问」重新授权。'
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

interface Props {
  id: GuideId;
  position: GuidePosition;
  onChange: (position: GuidePosition) => void;
  enabled: boolean;
  missing?: string;
}

function focusControl(control?: HTMLElement | null) {
  control?.focus({ preventScroll: true });
  control?.scrollIntoView?.({ block: 'center' });
}

export function NotificationSetupGuide({ id, position, onChange, enabled, missing }: Props) {
  const guide = guides[id];
  const { expanded, step } = position;
  const current = guide.steps[step];
  const last = step === guide.steps.length - 1;
  const { field } = current;

  return (
    <section className="ntf-guide" aria-label="新手设置指引">
      <button className="ntf-guide-toggle" type="button" aria-expanded={expanded}
        onClick={() => onChange({ step, expanded: !expanded })}>
        <BookOpen size={16} aria-hidden="true" />
        设置指引
        <span>第 {step + 1} 步，共 {guide.steps.length} 步</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {expanded && (
        <>
          <nav aria-label="设置步骤">
            {guide.steps.map(({ label }, index) => (
              <button key={label} type="button" aria-current={step === index ? 'step' : undefined}
                onClick={() => onChange({ step: index, expanded })}>
                <span>{index + 1}</span>{label}
              </button>
            ))}
          </nav>
          <div className="ntf-guide-body" aria-live="polite">
            <div>
              <h5>{current.title}</h5>
              {current.instructions.map((instruction) => <p key={instruction}>{instruction}</p>)}
            </div>
            {current.link?.scan && <InstallCode href={current.link.href} />}
          </div>
          <div className="ntf-guide-actions">
            {current.link && (
              <a href={current.link.href} target={current.link.href.startsWith('#') ? undefined : '_blank'} rel="noreferrer">
                {current.link.label}<ArrowUpRight size={14} aria-hidden="true" />
              </a>
            )}
            {field && (
              <button type="button" onClick={() => focusControl(document.getElementById(field.id))}>
                {field.label}<ArrowRight size={14} aria-hidden="true" />
              </button>
            )}
            {step > 0 && <button type="button" className="ntf-guide-back"
              onClick={() => onChange({ step: step - 1, expanded })}>上一步</button>}
            {!last ? (
              <button type="button" className="ntf-guide-next"
                onClick={() => onChange({ step: step + 1, expanded })}>下一步<ArrowRight size={14} aria-hidden="true" /></button>
            ) : (
              <button type="button" className="ntf-guide-next" onClick={(event) => {
                const card = event.currentTarget.closest('.cz-ntf-card');
                const target = missing ? document.getElementById(missing) : card?.querySelector<HTMLElement>(
                  enabled ? '.cz-ntf-actions-row .is-primary' : '.cz-ntf-card-head input'
                );
                focusControl(target);
              }}>{missing ? '补全配置' : enabled ? '去测试' : '找到开关'}<ArrowRight size={14} aria-hidden="true" /></button>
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
