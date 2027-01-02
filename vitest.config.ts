import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          include: [
            'tests/schema.test.ts',
            'tests/migrator.test.ts',
            'tests/mcp-server.test.ts',
            'tests/mcp-upgrade-resilience.test.ts',
            'tests/server.test.ts',
            'tests/concurrency-regression.test.ts',
            'tests/kb.test.ts',
            'tests/kb-semantic-hybrid.test.ts',
            'tests/connectors.test.ts',
            'tests/agent-bridge.test.ts',
            'tests/agent-linker.test.ts',
            'tests/model-catalog.test.ts',
            'tests/prompts-and-discovery.test.ts',
            'tests/agent-logs-connector.test.ts',
            'tests/scheduler.test.ts',
            'tests/setup-doctor.test.ts',
            'tests/v2-integration.test.ts',
            'tests/card-crud-and-reset.test.ts',
            'tests/packs-domain-empty.test.ts',
            'tests/vault.test.ts',
            'tests/vault-bills.test.ts',
            'tests/vault-ledger-decoupling.test.ts',
            'tests/privacy-isolation.test.ts',
            'tests/lan-sync.test.ts',
            'tests/plugins.test.ts',
            'tests/plugin-data-bus.test.ts',
            'tests/plugin-contract-resilience.test.ts',
            'tests/plugin-upgrade-safety.test.ts',
            'tests/official-core-plugins.test.ts',
            'tests/plugin-ai-prompts-jarvis.test.ts',
            'tests/energy-workout.test.ts',
            'tests/obsidian-plugin.test.ts',
            'tests/feishu-sync.test.ts',
            'tests/notifications.test.ts',
            'tests/notification-schedules.test.ts',
            'tests/updater-and-compatibility.test.ts',
            'tests/updater-mcp-resilience.test.ts',
            'tests/desktop-runtime.test.ts',
            'tests/release-desktop-cli.test.ts',
            'tests/member-plugins-backend.test.ts',
            'tests/bookmarks-api.test.ts'
          ]
        }
      },
      {
        test: {
          name: 'jsdom',
          environment: 'jsdom',
          include: [
            'tests/molds-themes.test.ts',
            'tests/e2e-workbench.test.ts',
            'tests/v2-ui.test.tsx',
            'tests/industry-radar-ui.test.tsx',
            'tests/hash-routing.test.tsx',
            'tests/voice.test.ts',
            'tests/mold-editors.test.tsx',
            'tests/desk-shell-ux.test.tsx',
            'tests/desk-weather.test.tsx',
            'tests/packs-cabin-synergy.test.tsx',
            'tests/custom-module-aesthetics.test.tsx',
            'tests/onboarding-flow.test.tsx',
            'tests/pack-icon-system.test.tsx',
            'tests/jarvis-handoff.test.tsx',
            'tests/kb-reader-ui.test.tsx',
            'tests/kb-semantic-ui.test.tsx',
            'tests/vault-ui.test.tsx',
            'tests/vault-bills-ui.test.tsx',
            'tests/ledger-card-ui.test.tsx',
            'tests/plugins-ui.test.tsx',
            'tests/plugin-keepalive-ui.test.tsx',
            'tests/plugin-ai-prompts-ui.test.tsx',
            'tests/plugin-context-menu-ui.test.tsx',
            'tests/memo-plugin.test.tsx',
            'tests/charts-system.test.tsx',
            'tests/energy-workout-ui.test.tsx',
            'tests/obsidian-ui.test.tsx',
            'tests/feishu-sync-ui.test.tsx',
            'tests/notifications-ui.test.tsx',
            'tests/mcp-upgrade-banner-ui.test.tsx',
            'tests/updater-ui.test.tsx',
            'tests/desktop-external-links.test.tsx',
            'tests/member-plugins-ui.test.tsx',
            'tests/bookmarks-ui.test.tsx',
            'tests/mobile-polish.test.tsx'
          ]
        }
      }
    ]
  }
});
