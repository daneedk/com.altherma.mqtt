'use strict';

const Homey = require('homey');
const { estimatePowerWFromInvPrimaryWithFallback, integrateKwh, } = require('../../lib/power');
const createCsvLogger = require('../../lib/csv-logger');

//const CSV_HEADER = 'timestamp,operationMode,IUoperationMode,thermostat,threeWayValveDhw,defrost,buhStep1On,buhStep2On,dhwSet[C],dhwTemp[C],lwSetpointMain[C],rtSetpoint[C],indoorTemp[C],outdoorAirTemp[C],leavingWaterTemp[C],inletWaterTemp[C],flow[Lpm],invPrimaryCurrent[A],electricalPower[W],totalElectricalPower[W],thermalPower[W],COP,delta[Wh]';
const CSV_HEADER = 'timestamp,operationMode,IUoperationMode,thermostat,threeWayValveDhw,defrost,buhStep1On,buhStep2On,dhwSet[C],dhwTemp[C],lwSetpointMain[C],rtSetpoint[C],indoorTemp[C],outdoorAirTemp[C],leavingWaterTemp[C],inletWaterTemp[C],flow[Lpm],invPrimaryCurrent[A],electricalPower[W],totalElectricalPower[W],thermalPower[W],COP,delta[Wh],extIndoorTemp[C]';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

module.exports = class Heatpump extends Homey.Device {
  _deltaTBuffer = [];
  _thermalValid = false;
  _lastThermalPowerKW = 0;
  _lastCop = 0;
  _lastErrorLogTime = 0;
  csvLogger = null;

  async onInit() {
    this.log('Heat Pump has been initialized');

    this._onMqttData = this._processMqttData.bind(this);
    this.homey.app.on('sendMqttData', this._onMqttData);
    await this._updateCsvLogger();
    this.homey.settings.on('set', (name) => this._onSettingsChanged(name));

    this._resetInterval = this.homey.setInterval(
      () => this.checkResets().catch(this.error),
      30 * 60 * 1000
    );

    this._prevTs = null;
    this._prevPowerW = 0;
    this._energyKwh = 0;

    // temporary code for getting the correct capabilities
    if (!this.hasCapability('target_temperature_own')) {
      await this.addCapability('target_temperature_own');
    }
    if (!this.hasCapability('measure_temperature.indoor')) {
      await this.addCapability('measure_temperature.indoor');
    }
    if (this.hasCapability('measure_temperature.target')) {
      await this.removeCapability('measure_temperature.target');
    }
    if (!this.hasCapability('delta_temperature')) {
      await this.addCapability('delta_temperature');
    }
    if (this.hasCapability('measure_temperature.deltaT')) {
      await this.removeCapability('measure_temperature.deltaT');
    }
    if (!this.hasCapability('meter_power')) {
      await this.addCapability('meter_power');
    }
    if (this.hasCapability('meter_power.day')) {
      await this.removeCapability('meter_power.day');
    }

    // Reorder the capabilties once
    const reorderHPCapabilities = this.homey.settings.get('reorderHPCapabilities1');
    if (!reorderHPCapabilities) {
        this.log ('- reordering capabilites Heat Pump');
        await this.removeCapability("operation_mode");
        await this.removeCapability("thermostat_on_off");
        await this.removeCapability("space_heating");
        await this.removeCapability("measure_temperature.outdoor");
        await this.removeCapability("measure_temperature.indoor");
        await this.removeCapability("measure_temperature.leavingWater");
        await this.removeCapability("measure_temperature.returningWater");
        await this.removeCapability("delta_temperature");
        await this.removeCapability("target_temperature_own");
        await this.removeCapability("measure_temperature.lwSetPoint");
        await this.removeCapability("measure_water");
        await this.removeCapability("measure_power");
        await this.removeCapability("meter_power");
        await this.removeCapability("meter_power.month");
        await this.removeCapability("meter_power.year");
        await this.removeCapability("measure_cop");

        delay(500)
        await this.addCapability("operation_mode");
        delay(500)
        await this.addCapability("measure_temperature.outdoor");
        delay(500)
        await this.addCapability("measure_temperature.indoor");
        delay(500)
        await this.addCapability("target_temperature_own");
        delay(500)
        await this.addCapability("measure_temperature.leavingWater");
        delay(500)
        await this.addCapability("measure_temperature.returningWater");
        delay(500)
        await this.addCapability("delta_temperature");
        delay(500)
        await this.addCapability("measure_water");
        delay(500)
        await this.addCapability("measure_power");
        delay(500)
        await this.addCapability("measure_cop");
        delay(500)
        await this.addCapability("thermostat_on_off");
        delay(500)
        await this.addCapability("meter_power");
        delay(500)
        await this.addCapability("meter_power.month");
        delay(500)
        await this.addCapability("meter_power.year");
        delay(500)
        await this.addCapability("space_heating");
        delay(500)
        await this.addCapability("measure_temperature.lwSetPoint");

        this.homey.settings.set('reorderHPCapabilities1', true);
        this.log ('- reordering done');
    }
  }

  async onAdded() {
    this.log('Heatpump has been added');
  }

  /**
   * onSettings is called when the user updates the device's settings.
   * @param {object} event the onSettings event data
   * @param {object} event.oldSettings The old settings object
   * @param {object} event.newSettings The new settings object
   * @param {string[]} event.changedKeys An array of keys changed since the previous version
   * @returns {Promise<string|void>} return a custom message that will be displayed
   */
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    this.log('Heatpump settings where changed');
  }

  /**
   * onRenamed is called when the user updates the device's name.
   * This method can be used this to synchronise the name to the device.
   * @param {string} name The new name
   */
  async onRenamed(name) {
    this.log('Heatpump was renamed');
  }

  async _onSettingsChanged(name) {
    if (name === 'isDebugEnabled' || name === 'csvLogRetentionDays') {
      await this._updateCsvLogger();
    }
  }

  async _updateCsvLogger() {
    const isDebugEnabled = !!this.homey.settings.get('isDebugEnabled');
    const storedRetentionDays = Number(this.homey.settings.get('csvLogRetentionDays'));
    const retentionDays = Number.isFinite(storedRetentionDays) && storedRetentionDays > 0 ? storedRetentionDays : 30;

    if (isDebugEnabled && !this.csvLogger) {
      this.csvLogger = await createCsvLogger(CSV_HEADER, { retentionDays });
    } else if (!isDebugEnabled && this.csvLogger) {
      await this.csvLogger.stop();
      this.csvLogger = null;
    }
  }

  async onDeleted() {
    if (this._onMqttData) {
      this.homey.app.off('sendMqttData', this._onMqttData);
    }
    if (this.csvLogger) {
      await this.csvLogger.stop();
      this.csvLogger = null;
    }

    this.log('Heatpump has been deleted');
  }

  async checkResets() {
    const now = new Date();

    const tz = this.homey.clock.getTimezone();
    const day = now.toLocaleDateString('en-CA', { timeZone: tz });
    const month = day.slice(0, 7);
    const year = day.slice(0, 4);

    /*
    if (this.getStoreValue('lastDailyReset') !== day) {
      await this.setCapabilityValue('meter_power.day', 0);
      await this.setStoreValue('lastDailyReset', day);
    }
    */

    if (this.getStoreValue('lastMonthlyReset') !== month) {
      await this.setCapabilityValue('meter_power.month', 0);
      await this.setStoreValue('lastMonthlyReset', month);
    }

    if (this.getStoreValue('lastYearlyReset') !== year) {
      await this.setCapabilityValue('meter_power.year', 0);
      await this.setStoreValue('lastYearlyReset', year);
    }
  }

  async _processMqttData(data) {
    //this.log('Heatpump device received:',data);
    try {

      if (data.errorType === 'Error') {
        const now = Date.now();
        if (now - this._lastErrorLogTime >= 60 * 60 * 1000) {
          // Log Error
          this.log(this.homey.__('error.log_prefix'), data.errorCode, this.homey.__('error.log_suffix'));
          // Create Timeline notification
          await this.homey.notifications.createNotification({
            excerpt: `${this.homey.__('error.log_prefix')} ${data.errorCode} ${this.homey.__('error.log_suffix')}`,
          });
          // trigger error flowcard
          const tokens = { error: data.errorCode };
          this.homey.app._triggerAppError.trigger(tokens);
          this._lastErrorLogTime = now;
        }
      } else {
        this._lastErrorLogTime = 0;
      }

      let operationMode = data.IUoperationMode;
      if (data.invPrimaryCurrent === 0) {
        operationMode = 'fanonly';
      }
      await this.setCapabilityValue('operation_mode', operationMode);
      this._compressorRps = data.invFrequencyRps;
      this._suctionTemp = data.suctionTemp;
      this._liquidTemp = data.liquidTemp;
      this._highPressure = data.highPressure;
      this._lowPressure = data.lowPressure;
      this._waterPressure = data.waterPressure;
      this._leavingWaterBeforeBuh = data.leavingWaterTempBeforeBUH;
      this._threeWayValveDhw = data.threeWayValveDhw;
      this._dhwTankTemp = data.dhwTankTemp;
      this._dhwSetpoint = data.dhwSetpoint;

      await this.setCapabilityValue('thermostat_on_off',data.thermostatOn ? 'on' : 'off');
      await this.setCapabilityValue('space_heating',data.spaceHeatingOn ? 'on' : 'off');
      await this.setCapabilityValue('measure_temperature.outdoor', data.outdoorAirTemp);
      await this.setCapabilityValue('measure_temperature.indoor', data.indoorTemp);
      await this.setCapabilityValue('measure_temperature.leavingWater', data.leavingWaterTemp);
      await this.setCapabilityValue('measure_temperature.returningWater', data.inletWaterTemp);

      const leaving = data.leavingWaterTemp;
      const returning = data.inletWaterTemp;

      if (
        typeof leaving === 'number' &&
        typeof returning === 'number'
      ) {
        const rawDeltaT = leaving - returning;
        const smoothedDeltaT = this._getSmoothedDeltaT(rawDeltaT);
        if (smoothedDeltaT !== null) {
          await this.setCapabilityValue('delta_temperature', smoothedDeltaT);
        }

      }

      await this.setCapabilityValue('measure_temperature.lwSetPoint', data.lwSetpointMain);
      await this.setCapabilityValue('target_temperature_own', data.rtSetpoint);
      await this.setCapabilityValue('measure_water', data.flowLpm);

      await this.checkResets();

      // Code for Smart Meter, when it's installed:
      /*
      await this.setCapabilityValue('measure_power', data.measurePower);
      const deltaKWh = data.pulseDelta / data.pulsePerKWh;
      */
      // Code for estimated power and energy usage bast of of INV Primary Current
      const isSpaceHeating = (data.invPrimaryCurrent > 0 && data.threeWayValveDhw === false) || data.spaceHeatingOn === true;

      const electricalPowerW = estimatePowerWFromInvPrimaryWithFallback(data.invPrimaryCurrent, data.voltageL1, data.voltageL2, data.voltageL3,{eta: 0.90, is3phaseEnabled: this.homey.app.is3phaseEnabled,});

      const jitter = 1 + (Math.random() * 0.08 - 0.04);
      const continuousPowerW = this.homey.app.getContinuousPowerW() * jitter;

      let buhPowerW = 0;
      if (data.buhStep1On) buhPowerW += this.homey.app.getBuhStep1W();
      if (data.buhStep2On) buhPowerW += this.homey.app.getBuhStep2W();
      this._buhPowerW = buhPowerW;

      const totalElectricalPowerW = electricalPowerW + continuousPowerW + buhPowerW;
      const { deltaKWh, first } = this._updatePowerAndEnergy(totalElectricalPowerW, data.receivedAt);
      const { thermalPowerKW, cop } = this._calculateThermalPowerAndCop(data, electricalPowerW);

      if (first) {
        console.log(CSV_HEADER);
      }

      if (isSpaceHeating) {
        //this.log('Space Heating seems active', Math.round(totalElectricalPowerW), 'Watt', deltaKWh, 'ΔkWh');
        if (!first) {
          await this.setCapabilityValue('measure_power', Math.round(totalElectricalPowerW));
          await this.setCapabilityValue('measure_cop', Math.round(cop * 10) / 10);
        }

        await this.setCapabilityValue('meter_power', (this.getCapabilityValue('meter_power') || 0) + deltaKWh);
        //await this.setCapabilityValue('meter_power.day', (this.getCapabilityValue('meter_power.day') || 0) + deltaKWh);
        await this.setCapabilityValue('meter_power.month', (this.getCapabilityValue('meter_power.month') || 0) + deltaKWh);
        await this.setCapabilityValue('meter_power.year', (this.getCapabilityValue('meter_power.year') || 0) + deltaKWh);
      } else {
        await this.setCapabilityValue('measure_power', Math.round(totalElectricalPowerW));
        if (this.getCapabilityValue('measure_cop') !== 0) await this.setCapabilityValue('measure_cop', 0);
      }

      //let logLine = new Date().toISOString()+','+ data.operationMode + ',' + data.IUoperationMode + ',' + data.thermostatOn + ',' + data.threeWayValveDhw + ',' + data.defrostOperation + ',' + data.buhStep1On + ',' + data.buhStep2On + ',' + data.dhwSetpoint + ',' + data.dhwTankTemp + ',' + data.lwSetpointMain + ',' + data.rtSetpoint + ',' + (data.indoorTemp ?? '') + ',' + data.outdoorAirTemp + ',' + data.leavingWaterTempBeforeBUH + ',' + data.inletWaterTemp + ',' + data.flowLpm + ',' + data.invPrimaryCurrent + ',' + Math.round(electricalPowerW) + ',' + Math.round(totalElectricalPowerW) + ',' + Math.round(thermalPowerKW*1000) + ',' +  Math.round(cop * 10) / 10 + ',' + Math.round((deltaKWh*1000) * 10) / 10
      let logLine = new Date().toISOString()+','+ data.operationMode + ',' + data.IUoperationMode + ',' + data.thermostatOn + ',' + data.threeWayValveDhw + ',' + data.defrostOperation + ',' + data.buhStep1On + ',' + data.buhStep2On + ',' + data.dhwSetpoint + ',' + data.dhwTankTemp + ',' + data.lwSetpointMain + ',' + data.rtSetpoint + ',' + (data.indoorTemp ?? '') + ',' + data.outdoorAirTemp + ',' + data.leavingWaterTempBeforeBUH + ',' + data.inletWaterTemp + ',' + data.flowLpm + ',' + data.invPrimaryCurrent + ',' + Math.round(electricalPowerW) + ',' + Math.round(totalElectricalPowerW) + ',' + Math.round(thermalPowerKW*1000) + ',' +  Math.round(cop * 10) / 10 + ',' + Math.round((deltaKWh*1000) * 10) / 10 + ',' + (data.extIndoorAmbientTemp ?? '')

      console.log(logLine);

      if (this.csvLogger) {
        await this.csvLogger.writeRow(logLine);
      }

    } catch (error) {
      this.error('device.js _processMqttData error', error)
      throw error;
    }

  }

  // helper
  _updatePowerAndEnergy(totalPowerW, ts) {
    const now = ts ?? Date.now();

    if (this._prevTs == null) {
      this._prevTs = now;
      this._prevPowerW = totalPowerW;
      return { deltaKWh: 0, first: true };
    }

    const dtSeconds = (now - this._prevTs) / 1000;

    if (dtSeconds <= 0) {
      this._prevTs = now;
      this._prevPowerW = totalPowerW;
      return { deltaKWh: 0, first: false };
    }

    const deltaKWh = integrateKwh(this._prevPowerW, totalPowerW, dtSeconds);

    this._prevPowerW = totalPowerW;
    this._prevTs = now;

    return { deltaKWh, first: false };
  }

  // helper
  _calculateThermalPowerAndCop(data, electricalPowerW) {
    let thermalPowerKW = 0;
    let cop = 0;

    const flowLpm = Number(data.flowLpm);
    const lwtBefore = Number(data.leavingWaterTempBeforeBUH);
    const inlet = Number(data.inletWaterTemp);
    const elecW = Number(electricalPowerW);

    // hysteresis thresholds
    const DT_ON  = 0.40;
    const DT_OFF = 0.20;

    const running = Number.isFinite(elecW) && elecW > 50;

    const inputsOk =
      running &&
      Number.isFinite(flowLpm) && flowLpm > 0 &&
      Number.isFinite(lwtBefore) &&
      Number.isFinite(inlet);

    if (!inputsOk) {
      this._thermalValid = false;
      return { thermalPowerKW: 0, cop: 0 };
    }

    const flowM3h = flowLpm * 0.06;
    const deltaT = lwtBefore - inlet;

    // update validity using hysteresis
    if (!this._thermalValid && deltaT >= DT_ON) this._thermalValid = true;
    if ( this._thermalValid && deltaT <= DT_OFF) this._thermalValid = false;

    if (this._thermalValid && Number.isFinite(deltaT) && deltaT > 0) {
      thermalPowerKW = 1.16 * flowM3h * deltaT;
      cop = thermalPowerKW / (elecW / 1000);

      this._lastThermalPowerKW = thermalPowerKW;
      this._lastCop = cop;
    } else {
      thermalPowerKW = 0;
      cop = 0;
    }

    return { thermalPowerKW, cop };
  }

  // helper
  _getSmoothedDeltaT(rawDeltaT) {
    const MAX_SAMPLES = 5; // ~2.3 minutes @ 28s

    if (typeof rawDeltaT !== 'number') return null;

    // allow negative deltaT, but clamp extreme nonsense
    const clampedDeltaT = Math.max(-30, Math.min(30, rawDeltaT));

    this._deltaTBuffer.push(clampedDeltaT);
    if (this._deltaTBuffer.length > MAX_SAMPLES) {
      this._deltaTBuffer.shift();
    }

    const avg =
      this._deltaTBuffer.reduce((sum, v) => sum + v, 0) /
      this._deltaTBuffer.length;

    return Math.round(avg * 10) / 10; // 1 decimal
  }

};
