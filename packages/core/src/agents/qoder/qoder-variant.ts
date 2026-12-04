export type QoderKind = 'qoder' | 'qodercn'

// What separates Qoder Global from Qoder CN: distinct command names, native binaries, config
// environment variables, default homes, npm packages and install hosts.
export type QoderVariant = {
  readonly kind: QoderKind
  readonly label: string
  readonly idPrefix: QoderKind
  readonly cli: string
  readonly binaryName: string
  readonly binEnvVar: string
  readonly configEnvVar: string
  readonly defaultHomeDirName: string
  readonly packageName: string
  readonly installHost: string
  readonly missingReason: string
  readonly helpIdentity: RegExp
}

export const QODER_VARIANTS: Record<QoderKind, QoderVariant> = {
  qoder: {
    kind: 'qoder',
    label: 'Qoder（国际版）',
    idPrefix: 'qoder',
    cli: 'qoder',
    binaryName: 'qodercli',
    binEnvVar: 'QODER_CLI_BIN',
    configEnvVar: 'QODER_CONFIG_DIR',
    defaultHomeDirName: '.qoder',
    packageName: '@qoder-ai/qodercli',
    installHost: 'https://qoder.com',
    missingReason: 'qoder-cli-missing',
    helpIdentity: /\bUsage:\s*qodercli\b|\bQoder CLI\b(?!\s*CN)/i
  },
  qodercn: {
    kind: 'qodercn',
    label: 'Qoder CN（国内版）',
    idPrefix: 'qodercn',
    cli: 'qodercn',
    binaryName: 'qoderclicn',
    binEnvVar: 'QODERCN_CLI_BIN',
    configEnvVar: 'QODERCN_CONFIG_DIR',
    defaultHomeDirName: '.qoder-cn',
    packageName: '@qodercn-ai/qoderclicn',
    installHost: 'https://qoder.com.cn',
    missingReason: 'qodercn-cli-missing',
    helpIdentity: /\bUsage:\s*qoderclicn\b|\bQoder CLI CN\b/i
  }
}
