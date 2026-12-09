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
        name: device.getName(),
        outdoorTemp: device.getCapabilityValue('measure_temperature.outdoor'),
        compressorSpeed: device._compressorRps,
        suctionTemp: device._suctionTemp,
        liquidTemp: device._liquidTemp,
        highPressure: device._highPressure,
        lowPressure: device._lowPressure,
        flowLpm: device.getCapabilityValue('measure_water'),
        leavingWaterTemp: device._leavingWaterBeforeBuh,
        returningWaterTemp: device.getCapabilityValue('measure_temperature.returningWater'),
        deltaTemp: device.getCapabilityValue('delta_temperature'),
      };
    } catch (err) {
      homey.log && homey.log('widget.outdoor-unit getStatus error: ' + String(err));
      return { error: String(err) };
    }
  },
};
