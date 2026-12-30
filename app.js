'use strict';

const Homey = require('homey');
const { MqttManager } = require('./lib/mqtt');
const requiredLabels = [
  'INV primary current (A)',
  'INV frequency (rps)',
  'Suction pipe temp.(R3T)',
  'Liquid pipe temp.(R6T)',
  'High Pressure',
  'Low Pressure',
  'DHW tank temp. (R5T)',
  'DHW setpoint',
  'Powerful DHW Operation. ON/OFF',
  '3way valve(On:DHW_Off:Space)',
  'BUH Step1',
  'BUH Step2',
  ['Thermostat ON/OFF', 'I/U Thermostat ON/OFF', 'O/U Thermostat ON/OFF'],
  'Space heating Operation ON/OFF',
  'R1T-Outdoor air temp.',
  'Leaving water temp. after BUH (R2T)',
  'Inlet water temp.(R4T)',
  'LW setpoint (main)',
  'RT setpoint',
  'Flow sensor (l/min)',
  ['Error Code', 'I/U Error Code', 'O/U Error Code'],
  'Error detailed code',
  ['Error type', 'I/U Error type', 'O/U Error type'],
];
let prevWarning


module.exports = class AlthermaMQTTApp extends Homey.App {

  async onInit() {

    this.log('AlthermaMQTTApp initializing');
    this.mqtt = new MqttManager({
      app: this,
      onMessage: this._handleMqttMessage.bind(this),
    });

    this.currentPowerW = null;

    this._voltageL1 = 230;
    this._voltageL2 = 230;
    this._voltageL3 = 230;
    this._indoorTemp = 20;

    // On first run, inform user to go to the apps settings to configure the app.
    const warned = this.homey.settings.get('setup_notified');
    if (!warned) {
      await this.homey.notifications.createNotification({
        excerpt: this.homey.__('setup.notification'),
      });
      this.homey.settings.set('mqttStatus', 'notauthenticated');
      this.homey.settings.set('setup_notified', true);
    }

    await this._notifyUpdate();

    // get Actual voltages when configured in the app settings
    this.powerTopics = this.homey.settings.get('powerTopics');
    if (!this.powerTopics) {
      this.powerTopics = {
        voltage1: 'espaltherma/grid/voltage1',
        voltage2: 'espaltherma/grid/voltage2',
        voltage3: 'espaltherma/grid/voltage3',
      };
      this.homey.settings.set('powerTopics',this.powerTopics);
    }

    // get Actual indoor temperature when configured in the app settings
    this.indoorTempTopic = this.homey.settings.get('indoorTempTopic');
    if (!this.indoorTempTopic) {
      this.indoorTempTopic = 'espaltherma/temperature/room';
      this.homey.settings.set('indoorTempTopic', this.indoorTempTopic);
    }

    this.is3phaseEnabled = this.homey.settings.get('is3phaseEnabled');

    // Default to true if the setting doesn't exist (null/undefined)
    if (this.is3phaseEnabled === null || this.is3phaseEnabled === undefined) {
      this.is3phaseEnabled = true;
    }

    let isExternalVoltageEnabled = this.homey.settings.get('isExternalVoltageEnabled');
    if (!isExternalVoltageEnabled) {
      this.isExternalVoltageEnabled = false;
    } else {
      this.isExternalVoltageEnabled = true;
    }

    let isExternalIndoorTempEnabled = this.homey.settings.get('isExternalIndoorTempEnabled');
    if (!isExternalIndoorTempEnabled) {
      this.isExternalIndoorTempEnabled = false;
    } else {
      this.isExternalIndoorTempEnabled = true;
    }

    // Act when settings change
    this.homey.settings.on('set', (name) => this._onSetSettings(name));

    // flowcards
    this._triggerAppError = this.homey.flow.getTriggerCard('app_error_occurred');
    this._triggerAppError.registerRunListener();

    this._triggerAppWarning = this.homey.flow.getTriggerCard('app_warning_occurred');
    this._triggerAppWarning.registerRunListener();

    // catch all errors and send them to the log and flowcard
    const original = console.error;

    console.error = (...args) => {
        let errorText;

        errorText = args.map(arg => {
            if (arg instanceof Error) {
                return arg.stack || arg.toString();
            }
            return typeof arg === 'object' ? JSON.stringify(arg) : String(arg);
        }).join(' ');

        const tokens = { error: errorText };
        this._triggerAppError.trigger(tokens);

        original(...args);
    };

    // set the mqtt connection, is in lib/mqtt.js
    await this.mqtt.connect();

    // MQTT watchdog to inform user when no MQTT messages are received for ~ 3-5 minutes
    this._lastMqttMessageAt = Date.now();

    this._mqttWatchdog = setInterval(() => {
      const gapMs = Date.now() - this._lastMqttMessageAt;

      if (gapMs >= 3 * 60 * 1000) {
        const mins = Math.floor(gapMs / 60000);
        this.sendWarning("No MQTT data received for", `${mins} minutes`);
      } else {
        this.clearWarning();
      }
    }, 2 * 60 * 1000);

    // finished onInit()
    this.log('AlthermaMQTTApp has been initialized');
  }

  async _notifyUpdate() {
    const currentVersion = this.manifest.version;
    const lastNotifiedVersion = this.homey.settings.get('lastNotifiedUpdateVersion');

    if (lastNotifiedVersion === currentVersion) return;

    if (lastNotifiedVersion) {
      const key = 'update.notification.v' + currentVersion.replace(/\./g, '_');
      const text = this.homey.__(key);
      if (text && text !== key) {
        await this.homey.notifications.createNotification({ excerpt: text });
      }
    }

    this.homey.settings.set('lastNotifiedUpdateVersion', currentVersion);
  }

  async onUninit() {
    // remove the MQTT watchdog
    if (this._mqttWatchdog) clearInterval(this._mqttWatchdog);
  }

  getContinuousPowerW() {
    return Number(this.homey.settings.get('continuousPowerW') ?? 40);
  }

  getBuhStep1W() {
    return Number(this.homey.settings.get('buhStep1W') ?? 3000);
  }

  getBuhStep2W() {
    return Number(this.homey.settings.get('buhStep2W') ?? 6000);
  }

  async _onSetSettings(name) {
    if (name == 'mqtt') {
      this.log('MQTT settings changed, reconnecting…');
      this.mqtt.reconnect().catch(this.error);
    }
    else if (name === 'is3phaseEnabled') {
      this.is3phaseEnabled = this.homey.settings.get(name);
    }
    else if (name === 'isExternalVoltageEnabled') {
      this.isExternalVoltageEnabled = this.homey.settings.get(name);
    }
    else if (name === 'powerTopics') {
      this.powerTopics = this.homey.settings.get(name);
    }
    else if (name === 'indoorTempTopic') {
      this.indoorTempTopic = this.homey.settings.get(name);
    }
    else if (name === 'isExternalIndoorTempEnabled') {
      this.isExternalIndoorTempEnabled = this.homey.settings.get(name);
    }
  }

  async _handleMqttMessage(topic, msg) {
    this._lastMqttMessageAt = Date.now();

    if (this.isExternalVoltageEnabled === true) {

      const v = Number(msg);

      if (v >= 207 && v <= 253) {
        if (topic === this.powerTopics.voltage1) this._voltageL1 = v;
        if (topic === this.powerTopics.voltage2) this._voltageL2 = v;
        if (topic === this.powerTopics.voltage3) this._voltageL3 = v;
      }

      if (
        topic === this.powerTopics.voltage1 ||
        topic === this.powerTopics.voltage2 ||
        topic === this.powerTopics.voltage3
      ) {
        return;
      }
    }

    if (this.isExternalIndoorTempEnabled === true) {

      const t = Number(msg);

      if (t >= 0 && t <= 40) {
        if (topic === this.indoorTempTopic) this._indoorTemp = t;
      }

      if (topic === this.indoorTempTopic) {
        return;
      }
    }

    if (topic === 'LWT' && msg !== 'Online') {
      this.log('LWT:', msg);
      this.sendWarning('ESPAltherma went offline');
    } else if (topic === 'LWT') {
      this.clearWarning();
    }
    if (topic !== 'espaltherma/ATTR') return;

    const raw = this._parseJson(msg);
    if (!raw || typeof raw !== 'object') return;

//this.log(raw);

    if ( raw['Operation Mode'] != 'Fan Only' && raw['Operation Mode'] != 'Heating' ) {
      this.log('Operation Mode:',raw['Operation Mode'])
    }

    const normalized = this._normalizeAttr(raw);
    // add data to normalized information
    normalized.voltageL1 = this._voltageL1;
    normalized.voltageL2 = this._voltageL2;
    normalized.voltageL3 = this._voltageL3;
    normalized.indoorTemp = this.isExternalIndoorTempEnabled === true
      ? this._indoorTemp
      //: normalized.mainRtHeating;
      : normalized.indoorAmbientTemp;
    normalized.receivedAt = this._lastMqttMessageAt;

    this.emit('sendMqttData', normalized);
  }

  _parseJson(msg) {
    try {
      return JSON.parse(msg);
    } catch (e) {
      return null;
    }
  }

  _normalizeAttr(raw) {
    const missing = requiredLabels
      .filter(entry => (Array.isArray(entry) ? entry : [entry]).every(name => raw[name] === undefined))
      .map(entry => (Array.isArray(entry) ? entry[0] : entry));
    if (missing.length > 0) {
      this._warnMissingLabels(missing);
    }

    const onOff = v => (v === 'ON' ? 'on' : 'off');
    const opModeRaw = (raw['Operation Mode'] || '').toString().trim().toUpperCase();
    const IUopModeRaw = (raw['I/U operation mode'] || '').toString().trim().toUpperCase();

    // send warning is a low battery is detected (at least for M5StickC)
    const v = parseFloat(raw?.M5BatV);
    if (Number.isFinite(v) && v < 5) {
      this.sendWarning("Voltage low warning", raw.M5BatV); // or v
    } else {
      this.clearWarning();
    }

    return {
      // operation / status
      operationMode:
        opModeRaw === 'FAN ONLY' ? 'fanonly' :
        opModeRaw === 'HEATING'  ? 'heating'  :
        null,

      IUoperationMode:
        IUopModeRaw === 'DHW'? 'dhw':
        IUopModeRaw === 'HEATING'? 'heating':
        IUopModeRaw === 'HEATING + DHW'? 'heatingdhw':
        null,

      thermostatOn: (raw['I/U Thermostat ON/OFF'] ?? raw['O/U Thermostat ON/OFF'] ?? raw['Thermostat ON/OFF']) === 'ON',
      defrostOperation:  raw['Defrost Operation'] === 'ON',
      spaceHeatingOn: raw['Space heating Operation ON/OFF'] === 'ON',
      powerfulDhwOn: raw['Powerful DHW Operation. ON/OFF'] === 'ON',

      // errors
      errorType: raw['I/U Error type'] ?? raw['O/U Error type'] ?? raw['Error type'] ?? null,
      errorCode: (raw['I/U Error Code'] ?? raw['O/U Error Code'] ?? raw['Error Code'])
        ? raw['Error detailed code'] !== undefined
          ? `${(raw['I/U Error Code'] ?? raw['O/U Error Code'] ?? raw['Error Code']).trim()}-${String(raw['Error detailed code']).padStart(2, '0')}`
          : (raw['I/U Error Code'] ?? raw['O/U Error Code'] ?? raw['Error Code']).trim()
        : null,

      // temperatures (°C)
      outdoorAirTemp: raw['R1T-Outdoor air temp.'],
      leavingWaterTempBeforeBUH: raw['Leaving water temp. before BUH (R1T)'],
      leavingWaterTemp: raw['Leaving water temp. after BUH (R2T)'],
      inletWaterTemp: raw['Inlet water temp.(R4T)'],
      dhwTankTemp: raw['DHW tank temp. (R5T)'],
      suctionTemp: raw['Suction pipe temp.(R3T)'],
      liquidTemp: raw['Liquid pipe temp.(R6T)'],
      highPressure: raw['High Pressure'],
      lowPressure: raw['Low Pressure'],
      waterPressure: raw['Water pressure'],

      // power related information
      invPrimaryCurrent: raw['INV primary current (A)'],

      // Compressor revolutions per second (~HZ)
      invFrequencyRps: raw['INV frequency (rps)'],

      // room temperatures (°C)
      mainRtHeating:
        raw['Main RT Heating'] === 'OFF'
          ? null
          : Number(raw['Main RT Heating']),

      indoorAmbientTemp: raw['Indoor ambient temp. (R1T)'] ?? null,
      extIndoorAmbientTemp: raw['Ext. indoor ambient sensor (R6T)'] ?? null,

      // setpoints (°C)
      dhwSetpoint: raw['DHW setpoint'],
      lwSetpointMain: raw['LW setpoint (main)'],

      // room setpoint (°C)
      rtSetpoint: Number(raw['RT setpoint']),

      // 3 way valve DHW heating or Space heating
      threeWayValveDhw: raw['3way valve(On:DHW_Off:Space)'] === 'ON',

      // backup heater
      buhStep1On: raw['BUH Step1'] === 'ON',
      buhStep2On: raw['BUH Step2'] === 'ON',

      // flow
      flowLpm: raw['Flow sensor (l/min)'],

      // electrical
      measurePower: raw['Power Usage'],
      pulseDelta: raw['Pulse Delta'],
      pulsePerKWh: raw ['Pulses per kWh'],
      cop: raw.BE_COP,

      // system / diagnostics
      batteryVoltage: raw?.M5BatV,
      wifiRssi: raw.WifiRSSI,
      freeMem: raw.FreeMem,
    };
  }

  _warnMissingLabels(missing) {
    const now = Date.now();
    const cooldownMs = 60 * 60 * 1000;

    if (now - (this._lastMissingLabelWarn || 0) < cooldownMs) return;
    this._lastMissingLabelWarn = now;

    this.homey.notifications.createNotification({
      excerpt: this.homey.__('warning.missingLabels', { labels: missing.join(', ') }),
    });
  }


  sendWarning(text, value) {
    if (text === this.prevWarning) return;

    const warningText = value == null || value === ""
      ? text
      : `${text} | ${value}`;

    const tokens = { warning: warningText };
    this._triggerAppWarning.trigger(tokens);
    this.prevWarning = text;
  }

  clearWarning() {
    this.prevWarning = null;
  }

  // Called from device.js
  getCurrentPower() {
    return this.currentPowerW;
  }

};