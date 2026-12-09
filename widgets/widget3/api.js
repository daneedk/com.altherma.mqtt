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
        threeWayValveDhw: device._threeWayValveDhw,
      };
    } catch (err) {
      homey.log && homey.log('widget.widget3 getStatus error: ' + String(err));
      return { error: String(err) };
    }
  },
};