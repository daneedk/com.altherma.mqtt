'use strict';

function getHeatpump(homey) {
  const driver = homey.drivers.getDriver('heatpump');
  return driver.getDevices()[0] || null;
}

module.exports = {
  async getStatus({ homey }) {
    try {
      const device = getHeatpump(homey);
      if (!device) return { error: 'not found' };

      return {
        leavingWaterTemp: device.getCapabilityValue('measure_temperature.leavingWater'),
        returningWaterTemp: device.getCapabilityValue('measure_temperature.returningWater'),
        buhPowerW: device._buhPowerW,
        threeWayValveDhw: device._threeWayValveDhw,
        flowLpm: device.getCapabilityValue('measure_water'),
        dhwTankTemp: device._dhwTankTemp,
        dhwSetpoint: device._dhwSetpoint,
        waterPressure: device._waterPressure,
      };
    } catch (err) {
      homey.log && homey.log('widget.indoor-unit getStatus error: ' + String(err));
      return { error: String(err) };
    }
  },
};