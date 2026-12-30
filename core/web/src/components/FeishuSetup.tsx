import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  CircleHelp,
  Copy,
  FolderSync,
  LockKeyhole,
  X,
  ZoomIn
} from 'lucide-react';
import type { FeishuSyncStatusSnapshot } from '../hooks/useFeishuSyncApi.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';

const appIdPattern = /^cli_[a-zA-Z0-9_-]+$/;
const consoleUrl = 'https://open.feishu.cn/app';
const searchExamples: Record<string, { label: string; src: string; alt: string; hint: string }> = {
  'drive:drive': {
    label: '读写云文件',
    src: '/feishu-drive-search.png',
    alt: '搜索 drive:drive，找到「查看、评论、编辑和管理云空间中所有文件」',
    hint: '图中选中的是「应用身份权限」。请切到右侧「用户身份权限」，勾选同名的读写权限。'
  },
  offline_access: {
    label: '自动续期',
    src: '/feishu-offline-search.png',
    alt: '在用户身份权限下搜索 offline_access，找到「持续访问已授权的数据」',
    hint: '在「用户身份权限」下勾选「持续访问已授权的数据」，再点击「确认开通权限」。'
  }
};

function readAppId(value: string) {
  // Allow pasting a console URL without carrying its query or fragment into the link or config.
  const match = /^https:\/\/open\.feishu\.cn\/app\/(cli_[\w-]+)(?:[/?#]|$)/.exec(value.trim());
  return match?.[1] ?? value;
}

function FeishuExample({ src, alt, title, hint, variant }: {
  variant: 'credential' | 'search' | 'operation' | 'authorization';
  src: string;
  alt: string;
  title: string;
  hint?: string;
}) {
  const preview = useRef<HTMLDialogElement>(null);
  return (
    <figure className={`fs-example fs-${variant}-example`}>
      <button type="button" aria-label={`放大查看${title}`} aria-haspopup="dialog" onClick={() => preview.current?.showModal()}>
        <span className="fs-example-caption">
          <span>{title} · 已打码</span>
          <span><ZoomIn size={14} aria-hidden />放大查看</span>
        </span>
        <img src={src} alt={alt} />
      </button>
      {hint && <figcaption>{hint}</figcaption>}
      <dialog ref={preview} aria-label={`${title}大图`}
        onClick={(event) => { if (event.target === event.currentTarget) preview.current?.close(); }}>
        <div className="fs-example-caption">
          {title} · 已打码
          <button type="button" aria-label="关闭示例大图" onClick={() => preview.current?.close()}>
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="fs-example-scroll" tabIndex={0}>
          <img src={src} alt={alt} />
        </div>
        {hint && <p>{hint}</p>}
      </dialog>
    </figure>
  );
}

function AuthorizationGuide() {
  return (
    <div className="fs-authorization-guide">
      <ol aria-label="飞书弹窗授权步骤">
        <li>
          <strong>核对应用和账号</strong>
          <p>在电脑上点「保存并授权飞书」。弹窗里的应用名应与你创建的一致。如果组织或账号不对，点「使用其他账号」切换。</p>
        </li>
        <li>
          <strong>看清访问范围</strong>
          <p>飞书会允许应用查看、评论、编辑和管理你能访问的所有云文件，并持续访问已授权的数据。下方的同步选项只决定工作台同步哪些内容。</p>
        </li>
        <li>
          <strong>确认后再授权</strong>
          <p>同意这些权限后，在飞书弹窗右下角点「授权」。连接成功后回到工作台，点「立即智能同步」完成首次同步。</p>
        </li>
      </ol>
      <FeishuExample
        variant="authorization"
        title="授权弹窗示例"
        src="/feishu-guide/authorization.jpg"
        alt="飞书授权弹窗中，账号右侧可选使用其他账号，下方列出云文件权限和持续访问说明，底部有拒绝和授权按钮"
      />
    </div>
  );
}

function OperationHelp({ question, title, image, alt, hint }: {
  question: string;
  title: string;
  image: string;
  alt: string;
  hint: string;
}) {
  return (
    <details className="fs-help fs-operation-help">
      <summary>
        <CircleHelp size={15} aria-hidden />
        {question}
        <ChevronDown size={14} aria-hidden />
      </summary>
      <FeishuExample variant="operation" title={title} src={`/feishu-guide/${image}.jpg`} alt={alt} hint={hint} />
    </details>
  );
}

const publishExamples = [
  {
    image: 'version',
    title: '填写版本信息',
    hint: '在「版本管理与发布」点击「创建版本」。首次发布可填 1.0.0，更新说明可填「更新权限」。',
    alt: '版本详情表单，应用版本号为 1.0.0，更新说明为更新权限'
  },
  {
    image: 'availability',
    title: '设置可用范围',
    hint: '往下找到「可用范围」，点「编辑」把自己加入成员。个人使用只选自己即可，确认后点页面底部的「保存」。',
    alt: '可用范围中的部分成员、编辑入口和表单底部的保存按钮'
  },
  {
    image: 'submit',
    title: '申请线上发布',
    hint: '在版本详情右上角点「申请线上发布」，再在弹窗里确认一次。若提示需要审核，请留意飞书消息。',
    alt: '确认提交发布申请弹窗，右下角是申请线上发布按钮'
  },
  {
    image: 'notification',
    title: '查看审批消息',
    hint: '在飞书搜索「开发者小助手」。看到蓝色的「应用已提交审批」后，等待管理员处理即可。只有收到橙色「待你审批」的审核人需要进入管理后台。',
    alt: '开发者小助手发给申请人的蓝色通知和发给审核人的橙色通知'
  },
  {
    image: 'queue',
    title: '找到申请',
    admin: true,
    hint: '管理员从消息卡片点「进入管理后台审核」，在「工作台 → 应用审核」中找到对应应用和版本，点右侧「审核」。',
    alt: '管理后台的应用审核列表，应用行右侧有审核入口'
  },
  {
    image: 'review',
    title: '核对权限',
    admin: true,
    hint: '请管理员核对申请人、申请的云文件权限和可用范围，确认符合组织要求后，再点右上角的「通过」。',
    alt: '待审版本详情，右上角依次为拒绝、加签和通过'
  },
  {
    image: 'status',
    title: '等待上线',
    hint: '图中仍是「待上线」。请等「开发者小助手」发来发布成功的消息，再到飞书开放平台核对应用状态。',
    alt: '审核详情的版本号旁仍显示待上线，尚未确认发布成功'
  },
  {
    image: 'published',
    title: '确认发布成功',
    hint: '核对应用名称。看到顶部绿色的「已启用」和「当前修改均已发布」后，确认下方列表里有本机的回调地址，再回到工作台点「已发布，继续」。',
    alt: '飞书安全设置顶部显示已启用和当前修改均已发布，重定向 URL 列表中已有一条地址'
  }
];

function PublishGuide({ securityUrl }: { securityUrl: string }) {
  const [index, setIndex] = useState(0);
  const current = publishExamples[index];
  return (
    <div className="fs-publish" role="group" aria-label="发布与审核图解">
      <div className="fs-publish-list">
        {publishExamples.map(({ title, admin }, i) => (
          <button type="button" key={title} aria-current={index === i ? 'step' : undefined} onClick={() => setIndex(i)}>
            <span>{i + 1}</span>{title}{admin && <small>管理员</small>}
          </button>
        ))}
      </div>
      <div className="fs-publish-view">
        <div className="fs-publish-controls">
          <select aria-label="选择发布步骤" value={index} onChange={(e) => setIndex(Number(e.target.value))}>
            {publishExamples.map(({ title, admin }, i) => (
              <option key={title} value={i}>{i + 1}. {title}{admin && '（管理员）'}</option>
            ))}
          </select>
          <span>{index + 1} / {publishExamples.length}</span>
          {current.image === 'published' && <Link href={securityUrl}>去核对</Link>}
          <button type="button" aria-label="上一张" disabled={!index} onClick={() => setIndex(index - 1)}>
            <ArrowLeft size={16} aria-hidden />
          </button>
          <button type="button" aria-label="下一张" disabled={index === publishExamples.length - 1} onClick={() => setIndex(index + 1)}>
            <ArrowRight size={16} aria-hidden />
          </button>
        </div>
        <div aria-live="polite" aria-atomic="true">
          <FeishuExample
            variant="operation"
            title={current.title}
            src={`/feishu-guide/${current.image}.jpg`}
            alt={current.alt}
            hint={current.hint}
          />
        </div>
      </div>
    </div>
  );
}

const createGuide =
  'https://open.feishu.cn/document/home/introduction-to-custom-app-development/self-built-application-development-process?lang=zh-CN';
const publishGuide = 'https://open.feishu.cn/document/best-practices/intro-to-custom-app-review?lang=zh-CN';
const steps = [
  ['创建应用', '在飞书开放平台操作', '在飞书创建一个应用'],
  ['填写凭证', '复制两项应用信息', '把应用凭证粘贴到这里'],
  ['配置权限', '设置回调并发布', '让工作台读写飞书云文件'],
  ['授权连接', '确认同步内容', '确认同步内容，连接飞书']
];

function Link({ href, children, primary }: { href: string; children: React.ReactNode; primary?: boolean }) {
  return (
    <a className={primary ? 'fs-action' : 'fs-link'} href={href} target="_blank" rel="noreferrer">
      {children}
      <ArrowUpRight size={primary ? 17 : 14} aria-hidden />
    </a>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [result, setResult] = useState<boolean | null>(null);
  useEffect(() => {
    if (result === null) return;
    const timer = window.setTimeout(() => setResult(null), 3000);
    return () => window.clearTimeout(timer);
  }, [result]);
  return (
    <div className="fs-copy">
      <span>{label}</span>
      <code>{value}</code>
      <button
        type="button"
        aria-label={`复制${label}`}
        onClick={async () => setResult(await copyTextToClipboard(value))}
      >
        {result ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
        <span aria-live="polite">
          {result === true ? '已复制' : result === false ? '请手动选择复制' : '复制'}
        </span>
      </button>
    </div>
  );
}

/** In production OAuth uses the request host, while the snapshot defaults to 127.0.0.1.
 * A development proxy on another port uses the backend address unchanged. */
function callbackForBrowser(uri: string) {
  const callback = new URL(uri);
  if (
    callback.hostname === '127.0.0.1' &&
    location.hostname === 'localhost' &&
    location.port === callback.port
  ) {
    callback.hostname = 'localhost';
  }
  return callback.href;
}

interface SetupProps {
  status: FeishuSyncStatusSnapshot;
  busy: boolean;
  isLanClient?: boolean;
  onSave: (id: string, secret: string) => Promise<boolean>;
  onAuthorize: () => void;
  onNavigate: () => void;
  children: React.ReactNode;
}

export function FeishuSetup({
  status,
  busy,
  isLanClient = false,
  onSave,
  onAuthorize,
  onNavigate,
  children
}: SetupProps) {
  const [step, setStep] = useState(() => {
    if (status.authorized) return 1;
    if (status.configured && appIdPattern.test(status.config.appId)) return 2;
    return status.config.appId ? 1 : 0;
  });
  const [id, setId] = useState(status.config.appId);
  const [secret, setSecret] = useState('');
  const [attempted, setAttempted] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const shouldFocus = useRef(false);
  const appId = id.trim();
  const validId = appIdPattern.test(appId);
  const canReuse = status.configured && status.token.hasAppSecret && status.config.appId === appId;
  const ready = canReuse && validId && !secret.trim();
  const appUrl = validId ? `${consoleUrl}/${appId}` : consoleUrl;
  // Don't send a partially typed ID to the console. Keep saved legacy app IDs usable.
  const canLinkApp = validId && (canReuse || /^cli_[a-zA-Z0-9]{16}$/.test(appId));
  const idError = validId ? '' : '请复制以 cli_ 开头的完整 App ID。';
  const secretError = !secret.trim()
    ? canReuse
      ? ''
      : '请从同一个应用复制 App Secret。'
    : /^(cli_|[•*]+)|\s/.test(secret.trim())
      ? '请复制完整的 App Secret，检查是否误填了 App ID 或隐藏的星号。'
      : '';

  function go(next: number) {
    if (next === step) return;
    shouldFocus.current = true;
    setStep(next);
    setAttempted(false);
    onNavigate();
  }

  useEffect(() => {
    if (!shouldFocus.current) return;
    shouldFocus.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: 'nearest' });
  }, [step]);

  async function saveCredentials(event: React.FormEvent) {
    event.preventDefault();
    setAttempted(true);
    if (busy || idError || secretError) return;
    if (ready || (await onSave(appId, secret.trim()))) {
      setSecret('');
      go(2);
    }
  }

  const back = (
    <button className="fs-link" type="button" disabled={busy} onClick={() => go(step - 1)}>
      <ArrowLeft size={15} aria-hidden />
      上一步
    </button>
  );

  return (
    <div className="fs-setup">
      <nav aria-label="连接飞书的步骤">
        {steps.map(([label, hint], index) => (
          <button
            key={label}
            type="button"
            aria-current={step === index ? 'step' : undefined}
            disabled={busy || (index >= 2 && !ready)}
            onClick={() => go(index)}
          >
            <span className="fs-number" aria-hidden>
              {index < step ? <Check size={15} /> : index + 1}
            </span>
            <span>
              {label}
              <small>{hint}</small>
            </span>
          </button>
        ))}
      </nav>
      <div className="fs-stage">
        <div className="fs-heading">
          <h4 ref={heading} tabIndex={-1}>
            {steps[step][2]}
          </h4>
          {step === 0 && (
            <Link href={createGuide}>
              <BookOpen size={15} aria-hidden />
              官方教程
            </Link>
          )}
          {step === 1 && (
            <div className="fs-console-links">
              <Link href={consoleUrl}>{canLinkApp ? '应用列表' : '打开应用列表'}</Link>
              {canLinkApp && <Link href={`${appUrl}/baseinfo`}>凭证与基础信息</Link>}
            </div>
          )}
        </div>
        {step === 0 && (
          <>
            <p>
              登录飞书开放平台，点击<strong>「创建企业自建应用」</strong>
              。复制下方示例，选好图标后点击「创建」。
            </p>
            <div className="fs-samples">
              <CopyRow label="应用名称" value="C-Zero 工作台" />
              <CopyRow label="应用描述" value="将我的工作台数据同步到飞书云空间" />
            </div>
            <details className="fs-help">
              <summary>
                <CircleHelp size={15} aria-hidden />
                找不到「创建企业自建应用」？
                <ChevronDown size={14} aria-hidden />
              </summary>
              <p>
                先确认登录的账号和组织是否正确。如果组织限制了创建应用，请联系管理员开通创建权限，或请管理员创建应用并将你添加为开发者。
              </p>
            </details>
            <div className="fs-footer">
              <Link primary href={consoleUrl}>
                打开飞书开放平台
              </Link>
              <button type="button" className="fs-link" onClick={() => go(1)}>
                已有应用，填写凭证
                <ArrowRight size={16} aria-hidden />
              </button>
            </div>
          </>
        )}
        {step === 1 && (
          <form onSubmit={saveCredentials}>
            <p>
              {canLinkApp ? '打开右上角的「凭证与基础信息」。' : '打开应用列表，选中你创建的应用，再点左侧「凭证与基础信息」。'}
              分别点击 App ID 和 App Secret 旁的 <Copy size={14} aria-label="复制" />，粘贴到下方。密钥无需显示明文。
            </p>
            <FeishuExample
              variant="credential"
              title="飞书后台示例"
              src="/feishu-credentials-example.png"
              alt="飞书后台示例，左侧选中凭证与基础信息，右侧 App ID 和 App Secret 各有一个复制按钮"
            />
            <label className="cz-wiz-field">
              <span>应用 ID（App ID）</span>
              <input
                className="cz-input"
                value={id}
                autoComplete="off"
                spellCheck={false}
                maxLength={128}
                disabled={busy || status.authorized}
                placeholder="粘贴以 cli_ 开头的 App ID，或飞书应用后台网址"
                aria-invalid={attempted && !!idError}
                onChange={(event) => setId(readAppId(event.target.value))}
              />
              {attempted && idError && <small role="alert">{idError}</small>}
            </label>
            <label className="cz-wiz-field">
              <span>应用密钥（App Secret）</span>
              <input
                type="password"
                className="cz-input"
                value={secret}
                autoComplete="new-password"
                maxLength={256}
                disabled={busy}
                placeholder={canReuse ? '本机已保存，留空即可沿用' : '粘贴 App Secret，不要填飞书登录密码'}
                aria-invalid={attempted && !!secretError}
                onChange={(event) => setSecret(event.target.value)}
              />
              {attempted && secretError && <small role="alert">{secretError}</small>}
            </label>
            <div className="fs-tip">
              <LockKeyhole size={15} aria-hidden />
              密钥只保存在本机，请勿发给他人或放进截图。{status.authorized && '如需更换应用，请先断开授权。'}
            </div>
            <div className="fs-footer">
              {back}
              <button type="submit" className="fs-action" disabled={busy}>
                {busy ? '正在保存…' : ready ? '继续配置权限' : '保存并继续'}
                <ArrowRight size={16} aria-hidden />
              </button>
            </div>
          </form>
        )}
        {step === 2 && (
          <>
            <section>
              <h5>
                1. 添加重定向 URL <Link href={`${appUrl}/safe`}>安全设置</Link>
              </h5>
              <p>
                复制下方回调地址，打开「安全设置」，粘贴到「重定向 URL」输入框，点击「添加」。飞书授权后会通过这个地址回到工作台。
              </p>
              <div className="fs-samples">
                <CopyRow label="回调地址" value={callbackForBrowser(status.redirectUri)} />
              </div>
              <OperationHelp
                question="回调地址填在哪里？"
                title="添加重定向 URL"
                image="published"
                alt="安全设置的重定向 URL 输入框右侧有蓝色添加按钮，下方是已添加的地址列表"
                hint="看图中「添加」左边的输入框。添加后，在下方列表核对完整地址，已有相同地址就不用重复添加。图中应用已发布，首次配置时还看不到顶部的绿色提示。"
              />
            </section>
            <section>
              <h5>
                2. 开通用户身份权限 <Link href={`${appUrl}/auth`}>权限管理</Link>
              </h5>
              <p>
                点击「开通权限」，选择<strong>「用户身份权限」</strong>，逐个复制下面的权限名到飞书搜索框。
                云空间读写权限可管理你有权访问的所有云文件。
              </p>
              <OperationHelp
                question="在哪里点「开通权限」？"
                title="开通权限入口"
                image="permissions"
                alt="左侧选择权限管理，点击批量处理左侧的蓝色开通权限按钮"
                hint="在左侧「开发配置」下点「权限管理」。找到权限列表上方的「批量处理」，它左边的蓝色按钮就是「开通权限」。"
              />
              <div className="fs-search-grid">
                {status.requiredScopes.map((scope) => {
                  const example = searchExamples[scope];
                  return (
                    <div className="fs-search-item" key={scope}>
                      <CopyRow label={example?.label ?? '权限名称'} value={scope} />
                      {example && (
                        <FeishuExample
                          variant="search"
                          title={`${scope} 搜索示例`}
                          src={example.src}
                          alt={example.alt}
                          hint={example.hint}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
            <section>
              <h5>
                3. 发布应用
                <span className="fs-console-links">
                  <Link href={publishGuide}>官方发布教程</Link>
                  <Link href={`${appUrl}/version/create`}>创建版本</Link>
                </span>
              </h5>
              <p>提交申请后，普通成员只需等待发布通知。第 5、6 张图供管理员审核时参考。</p>
              <PublishGuide securityUrl={`${appUrl}/safe`} />
            </section>
            <div className="fs-footer">
              {back}
              <button className="fs-action" type="button" disabled={!ready || busy} onClick={() => go(3)}>
                已发布，继续
                <ArrowRight size={16} aria-hidden />
              </button>
            </div>
          </>
        )}
        {step === 3 && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (ready && !busy) onAuthorize();
            }}
          >
            <div className="fs-tip">
              <FolderSync size={16} aria-hidden />
              应用 {status.config.appId} · 请确认应用已发布，且你在可用范围内。
            </div>
            {isLanClient && (
              <div className="fs-tip" role="note">
                <LockKeyhole size={16} aria-hidden />
                当前正在局域网手机端访问：飞书首次 OAuth 授权回调固定指向电脑本机 127.0.0.1，请在电脑浏览器点击下方按钮完成首次授权；授权完成后，手机端可直接查看状态并执行推送/拉取/智能同步。
              </div>
            )}
            <AuthorizationGuide />
            {children}
            <details className="fs-help">
              <summary>
                <CircleHelp size={15} aria-hidden />
                授权失败怎么办？
                <ChevronDown size={14} aria-hidden />
              </summary>
              <p>
                提示重定向地址不匹配时，返回上一步重新复制完整地址，留意端口号。提示权限不足时，检查两项用户身份权限和版本审核状态。提示密钥错误时，回到「填写凭证」重新复制。
              </p>
            </details>
            <div className="fs-footer">
              {back}
              <button
                className="fs-action"
                type="submit"
                disabled={!ready || busy || isLanClient}
                title={isLanClient ? '请在电脑浏览器（127.0.0.1 / localhost）完成首次飞书 OAuth 授权' : undefined}
              >
                {busy
                  ? '正在连接…'
                  : isLanClient
                    ? '请在电脑端完成首次授权'
                    : '保存并授权飞书'}
                <ArrowUpRight size={17} aria-hidden />
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
