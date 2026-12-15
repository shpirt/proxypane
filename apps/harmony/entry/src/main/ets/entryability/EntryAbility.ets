/*
 * Copyright (c) 2026 Huawei Device Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { parseSessionPreferences, ThemeMode } from '@proxypane/contract';
import { HarmonyPreferencesStorage } from '../control/HarmonyPreferencesStorage';
import { appendLifecycleLog } from '../control/LifecycleLog';
import { applyApplicationColorMode } from '../theme/ThemeTokens';

const DOMAIN = 0x0000;

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onCreate');
    appendLifecycleLog(this.context.filesDir, 'ui', 'created');
  }

  onDestroy(): void {
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onDestroy');
    appendLifecycleLog(this.context.filesDir, 'ui', 'destroyed');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    // Main window is created, set main page for this ability
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onWindowStageCreate');

    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, 'testTag', 'Failed to load the content. Cause: %{public}s', JSON.stringify(err));
        return;
      }
      hilog.info(DOMAIN, 'testTag', 'Succeeded in loading the content.');
      let themeMode: ThemeMode = 'system';
      try {
        const raw = new HarmonyPreferencesStorage(this.context).readSync();
        if (raw !== undefined) {
          themeMode = parseSessionPreferences(raw).themeMode;
        }
      } catch (_prefErr) {
        themeMode = 'system';
      }
      if (!applyApplicationColorMode(this.context, themeMode)) {
        hilog.error(DOMAIN, 'testTag', 'Failed to apply saved colorMode.');
      }
    });
  }

  onWindowStageDestroy(): void {
    // Main window is destroyed, release UI related resources
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onWindowStageDestroy');
  }

  onConfigurationUpdate(): void {
    this.context.eventHub.emit('pp:configuration');
  }

  onForeground(): void {
    // Ability has brought to foreground
    hilog.info(DOMAIN, 'ProxyPaneUI', '%{public}s', 'Ability onForeground');
    appendLifecycleLog(this.context.filesDir, 'ui', 'foreground');
    this.context.eventHub.emit('pp:foreground');
  }

  onBackground(): void {
    // Ability has back to background
    hilog.info(DOMAIN, 'ProxyPaneUI', '%{public}s', 'Ability onBackground');
    appendLifecycleLog(this.context.filesDir, 'ui', 'background');
    this.context.eventHub.emit('pp:background');
  }
}