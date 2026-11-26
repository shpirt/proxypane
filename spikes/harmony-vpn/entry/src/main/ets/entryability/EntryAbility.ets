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

import { AbilityConstant, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { vpnProbeController } from '../vpn/ProbeController';

// Experiment-only local injection, e.g. `aa start ... --ps probeEndpoint <ip>:<port>`.
function applyEndpoint(want: Want): void {
  const raw = want.parameters?.probeEndpoint;
  if (typeof raw === 'string') {
    vpnProbeController.setEndpoint(raw);
  }
  const control = want.parameters?.probeControl;
  if (control === '1' || control === 'idle') {
    vpnProbeController.setControl(true, control === 'idle' ? 'idle' : '1');
  }
  const ipv6 = want.parameters?.probeIpv6;
  if (typeof ipv6 === 'string') {
    vpnProbeController.setIpv6(ipv6);
  }
  const variant = want.parameters?.probeVariant;
  if (typeof variant === 'string') {
    vpnProbeController.setVariant(variant);
  }
  const cancelAfter = want.parameters?.probeCancelAfterMs;
  if (typeof cancelAfter === 'string') {
    vpnProbeController.setCancelAfterMs(cancelAfter);
  }
  const idleMs = want.parameters?.probeIdleMs;
  if (typeof idleMs === 'string') {
    vpnProbeController.setIdleMs(idleMs);
  }
  if (want.parameters?.probeVpnDns !== undefined) {
    const vpnDns = want.parameters?.probeVpnDns;
    vpnProbeController.setVpnDns(typeof vpnDns === 'string' ? vpnDns : 'off');
  }
  if (want.parameters?.probeBindExperiment === '1') {
    vpnProbeController.setBindExperiment(true);
  }
  const fault = want.parameters?.probeProtectFault;
  if (typeof fault === 'string') {
    vpnProbeController.setProtectFault(fault);
  }
  if (want.parameters?.probeProtectMode !== undefined || want.parameters?.probeCoverage !== undefined) {
    const mode = want.parameters?.probeProtectMode;
    vpnProbeController.setCoverage(typeof mode === 'string' ? mode : 'socket',
      want.parameters?.probeCoverage === '1');
  }
  const outbound = want.parameters?.probeOutbound;
  if (typeof outbound === 'string') {
    vpnProbeController.setOutbound(outbound);
  }
}

const DOMAIN = 0x0000;

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    try {
      this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET);
    } catch (err) {
      hilog.error(DOMAIN, 'testTag', 'Failed to set colorMode. Cause: %{public}s', JSON.stringify(err));
    }
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onCreate');
    applyEndpoint(want);
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    applyEndpoint(want);
  }

  onDestroy(): void {
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onDestroy');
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
    });
  }

  onWindowStageDestroy(): void {
    // Main window is destroyed, release UI related resources
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onWindowStageDestroy');
  }

  onForeground(): void {
    // Ability has brought to foreground
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onForeground');
  }

  onBackground(): void {
    // Ability has back to background
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onBackground');
  }
}