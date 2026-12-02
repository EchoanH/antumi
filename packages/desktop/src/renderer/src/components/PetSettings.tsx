import { SupportActions } from './ContactAuthor'
import { useEffect, useId, useRef, useState } from 'react'
import { comparePetVersions, RpcError } from '@antumi/protocol'
import type { PetMode } from '../../../shared/desktop-pet'
import { canShowDesktopPet, resetDesktopPetPosition } from '../desktop-bridge'
import { getLocale, t, useLocale } from '../i18n'
import { BUILTIN_PET, cancelPet, installPet, refreshPets, removePet, usePetLibrary, usePetLibraryStore } from '../pet-library'
import { playPetSound } from '../pet-sound'
import { DEFAULT_PREFERENCES, setPreference, usePreferences } from '../preferences'
import { Resettable, Segmented, SettingsGroup, SettingsRow, Toggle } from './SettingsControls'
import { PetCreationGuide } from './PetCreationGuide'
import { BellIcon, MonitorIcon, SlidersIcon, SparkIcon, BoltIcon } from './icons'
import './pet-settings.css'

export function petName(id: string): string {
  const state = usePetLibraryStore.getState().state
  const entry = id === 'clay' ? BUILTIN_PET.manifest : state.catalog.find((p) => p.id === id) ?? state.installed.find((p) => p.id === id)
  return entry?.name[getLocale() === 'zh-CN' ? 'zh' : 'en'] ?? id
}

export function PetStylePicker({ labelId }: { labelId: string }) {
  const selected = usePreferences((s) => s.petStyle), locale = useLocale((s) => s.locale)
  const { state, ready, supported } = usePetLibrary()
  const [problem, setProblem] = useState<string | null>(null)
  const intent = useRef(0)
  useEffect(() => { if (supported) void refreshPets().catch(() => {}) }, [supported])
  const entries = [BUILTIN_PET.manifest, ...state.catalog, ...state.installed.filter((p) => p.id !== 'clay' && !state.catalog.some((c) => c.id === p.id))]
  const choose = async (id: string, update = false) => {
    const request = ++intent.current; setProblem(null)
    try {
      if (id !== 'clay' && (update || !state.installed.some((p) => p.id === id))) await installPet(id)
      if (request === intent.current) setPreference('petStyle', id)
    } catch (error) {
      if (error instanceof RpcError && error.reason === 'pet-cancelled') return
      // Why it failed (which host, through which proxy, timed out or refused) is the part to act on.
      setProblem(error instanceof RpcError && error.reason === 'pet-download-failed' && error.message ? t('Pet.downloadFailedBecause', { reason: error.message }) : t('Pet.downloadFailed'))
    }
  }
  const remove = async (id: string) => {
    intent.current++; setProblem(null)
    try { await removePet(id); if (usePreferences.getState().petStyle === id) setPreference('petStyle', 'clay') }
    catch { setProblem(t('Pet.removeFailed')) }
  }
  return <>
    <div className="pet-style-picker" role="radiogroup" aria-labelledby={labelId}>
      {entries.map((entry) => {
        const builtin = entry.id === 'clay', installed = builtin || state.installed.some((p) => p.id === entry.id)
        const download = state.downloads.find((d) => d.id === entry.id)
        const catalog = state.catalog.find((p) => p.id === entry.id)
        const installedVersion = state.installed.find((p) => p.id === entry.id)?.version
        const update = !!catalog && !!installedVersion && comparePetVersions(catalog.version, installedVersion) > 0
        return <div className="pet-style-card" key={entry.id}>
          <button type="button" role="radio" aria-checked={selected === entry.id} disabled={!!download || (!builtin && (!supported || !ready))} className="pet-style-option" onClick={() => void choose(entry.id)}>
            {builtin ? <span className="pet-style-art pet-style-builtin" style={{ backgroundImage: `url(${BUILTIN_PET.atlas})` }} /> : catalog ? <img className="pet-style-art" src={catalog.preview} alt="" /> : <span className="pet-style-art" />}
            <span className="pet-style-name">{entry.name[locale === 'zh-CN' ? 'zh' : 'en']}<span className="pet-style-check" aria-hidden="true">{selected === entry.id ? '✓' : ''}</span></span>
            <span className="pet-style-description">{entry.description[locale === 'zh-CN' ? 'zh' : 'en']}</span>
            <span className="pet-style-status">{builtin ? t('Pet.builtin') : download ? t('Pet.downloading', { percent: Math.floor(download.received / Math.max(1, download.total) * 100) }) : installed ? t('Pet.installed') : t('Pet.downloadAndUse', { size: Math.ceil((catalog?.size ?? 0) / 1024) })}</span>
          </button>
          {download && <div className="pet-style-actions"><progress value={download.received} max={download.total || 1} aria-label={t('Pet.downloadProgress')} /><button type="button" className="button ghost" onClick={() => { intent.current++; void cancelPet(entry.id).catch(() => setProblem(t('Pet.downloadFailed'))) }}>{t('Pet.cancelDownload')}</button></div>}
          {!builtin && installed && !download && <div className="pet-style-actions">{update && <button type="button" className="button ghost" onClick={() => void choose(entry.id, true)}>{t('Pet.updateAndUse')}</button>}<button type="button" className="button ghost" onClick={() => void remove(entry.id)}>{t('Pet.remove')}</button></div>}
        </div>
      })}
    </div>
    {!supported && <p className="settings-note">{t('Pet.downloadUnavailable')}</p>}
    {problem && <p className="pet-style-error" role="alert">{problem}<SupportActions error={problem} /></p>}
  </>
}

export function PetSettings() {
  useLocale((s) => s.locale)
  const mode = usePreferences((s) => s.petMode)
  const size = usePreferences((s) => s.petSize)
  const opacity = usePreferences((s) => s.petOpacity)
  const level = usePreferences((s) => s.petLevel)
  const showHud = usePreferences((s) => s.petShowHud)
  const showPermissionBubble = usePreferences((s) => s.petShowPermissionBubble)
  const notifyEvents = usePreferences((s) => s.petNotifyEvents)
  const notifySound = usePreferences((s) => s.petNotifySound)
  const edgeSnap = usePreferences((s) => s.petEdgeSnap)
  const dnd = usePreferences((s) => s.petDnd)
  const rememberPosition = usePreferences((s) => s.petRememberPosition)
  const savedPosition = usePreferences((s) => s.petSavedPosition)
  const miniEdge = usePreferences((s) => s.petMiniEdge)
  const styleId = useId()
  const desktopSupported = canShowDesktopPet()

  const activeLevel = level === 'off' ? 'medium' : level
  const effectiveMode: PetMode = mode === 'desktop' && !desktopSupported ? 'in-app' : mode

  const chooseMode = (nextMode: PetMode) => {
    if (nextMode !== 'off' && level === 'off') setPreference('petLevel', 'medium')
    setPreference('petMode', nextMode)
  }

  const handleResetPosition = () => {
    setPreference('petSavedPosition', null)
    setPreference('petMiniEdge', null)
    if (desktopSupported) resetDesktopPetPosition()
  }

  return (
    <>
      <SettingsGroup title={t('Pet.sectionMode')} icon={<MonitorIcon />}>
        <SettingsRow
          label={t('Pet.mode')}
          description={desktopSupported ? t('Pet.modeDescription') : `${t('Pet.modeDescription')} ${t('Pet.modeDesktopUnavailable')}`}
          control={(labelId) => (
            <Segmented
              labelId={labelId}
              value={effectiveMode}
              options={[
                { value: 'in-app', label: t('Pet.modeInApp') },
                ...(desktopSupported ? [{ value: 'desktop' as const, label: t('Pet.modeDesktop') }] : []),
                { value: 'off', label: t('Pet.modeOff') }
              ]}
              onChange={chooseMode}
            />
          )}
        />
        {desktopSupported && (
          <>
            <SettingsRow
              label={t('Pet.edgeSnap')}
              description={t('Pet.edgeSnapDescription')}
              control={(labelId) => (
                <Toggle labelId={labelId} checked={edgeSnap} onChange={(value) => setPreference('petEdgeSnap', value)} />
              )}
            />
            <SettingsRow
              label={t('Pet.rememberPosition')}
              description={t('Pet.rememberPositionDescription')}
              control={(labelId) => (
                <Toggle labelId={labelId} checked={rememberPosition} onChange={(value) => setPreference('petRememberPosition', value)} />
              )}
            />
            <SettingsRow
              label={t('Pet.resetPosition')}
              description={t('Pet.resetPositionDescription')}
              control={(labelId) => (
                <button
                  type="button"
                  className="button"
                  aria-labelledby={labelId}
                  disabled={mode !== 'desktop' && savedPosition === null && miniEdge === null}
                  onClick={handleResetPosition}
                >
                  {t('Pet.resetPosition')}
                </button>
              )}
            />
          </>
        )}
      </SettingsGroup>

      <section className="pet-style-section" aria-labelledby={styleId}>
        <h3 id={styleId} className="settings-subsection-title"><SparkIcon />{t('Pet.sectionAppearance')}</h3>
        <PetStylePicker labelId={styleId} />
      </section>
      <PetCreationGuide />
      <SettingsGroup>
        <SettingsRow
          label={t('Pet.size')}
          description={t('Pet.sizeDescription')}
          control={(labelId) => (
            <Resettable
              changed={size !== DEFAULT_PREFERENCES.petSize}
              label={t('Pet.size')}
              onReset={() => setPreference('petSize', DEFAULT_PREFERENCES.petSize)}
            >
              <span className="pet-size-control">
                <input type="range" min={60} max={192} step={4} value={size} aria-labelledby={labelId} onChange={(e) => setPreference('petSize', Number(e.target.value))} />
                <output>{size} px</output>
              </span>
            </Resettable>
          )}
        />
        <SettingsRow
          label={t('Pet.opacity')}
          description={t('Pet.opacityDescription')}
          control={(labelId) => (
            <Resettable
              changed={opacity !== DEFAULT_PREFERENCES.petOpacity}
              label={t('Pet.opacity')}
              onReset={() => setPreference('petOpacity', DEFAULT_PREFERENCES.petOpacity)}
            >
              <span className="pet-size-control">
                <input type="range" min={40} max={100} step={5} value={opacity} aria-labelledby={labelId} onChange={(e) => setPreference('petOpacity', Number(e.target.value))} />
                <output>{opacity}%</output>
              </span>
            </Resettable>
          )}
        />
      </SettingsGroup>

      <SettingsGroup title={t('Pet.sectionBehavior')} icon={<SlidersIcon />}>
        <SettingsRow
          label={t('Pet.activity')}
          description={t('Pet.activityDescription')}
          control={(labelId) => (
            <Segmented
              labelId={labelId}
              value={activeLevel}
              options={[
                { value: 'quiet', label: t('Pet.quiet') },
                { value: 'medium', label: t('Pet.medium') },
                { value: 'lively', label: t('Pet.lively') }
              ]}
              onChange={(value) => setPreference('petLevel', value)}
            />
          )}
        />
        <SettingsRow
          label={t('Pet.dnd')}
          description={t('Pet.dndDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={dnd} onChange={(value) => setPreference('petDnd', value)} />
          )}
        />
      </SettingsGroup>

      <SettingsGroup title={t('Pet.sectionAssistant')} icon={<BoltIcon />}>
        <SettingsRow
          label={t('Pet.hudToggle')}
          description={t('Pet.hudToggleDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={showHud} onChange={(value) => setPreference('petShowHud', value)} />
          )}
        />
        <SettingsRow
          label={t('Pet.permissionBubbleToggle')}
          description={t('Pet.permissionBubbleToggleDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={showPermissionBubble} onChange={(value) => setPreference('petShowPermissionBubble', value)} />
          )}
        />
      </SettingsGroup>

      <SettingsGroup title={t('Pet.sectionNotifications')} icon={<BellIcon />}>
        <SettingsRow
          label={t('Pet.notifyEvents')}
          description={t('Pet.notifyEventsDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={notifyEvents} onChange={(value) => setPreference('petNotifyEvents', value)} />
          )}
        />
        <SettingsRow
          label={t('Pet.notifySound')}
          description={t('Pet.notifySoundDescription')}
          control={(labelId) => (
            <span className="pet-sound-control">
              <button type="button" className="button ghost" onClick={() => playPetSound('completed')}>
                {t('Pet.previewSound')}
              </button>
              <Toggle labelId={labelId} checked={notifySound} onChange={(value) => setPreference('petNotifySound', value)} />
            </span>
          )}
        />
      </SettingsGroup>
    </>
  )
}
