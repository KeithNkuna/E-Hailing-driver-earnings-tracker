// ==========================================
// 1. SUPABASE CLOUD CONFIGURATION
// ==========================================
const SUPABASE_URL = 'https://sjgsrbwpwaexkipeiiyx.supabase.co';
const SUPABASE_KEY = 'YOUR_PUBLISHABLE_KEY_HERE'; // Paste your sb_publishable_... key

const STORAGE_KEY = 'tmn_uber_fleet_logs_v1';
const DRIVERS_KEY = 'tmn_fleet_drivers_v1';
const CARS_KEY = 'tmn_fleet_cars_v1';

function getClient() {
  const hasUrl = SUPABASE_URL && !SUPABASE_URL.includes('YOUR_SUPABASE_URL');
  const hasKey = SUPABASE_KEY && !SUPABASE_KEY.includes('YOUR_PUBLISHABLE_KEY_HERE');
  if (hasUrl && hasKey && window.supabase) {
    return window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  }
  return null;
}

// ==========================================
// 2. FORMATTING & DATE HELPERS
// ==========================================
function formatZAR(amount) {
  return 'R ' + Number(amount || 0).toLocaleString('en-ZA', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function getShiftGross(log) {
  return Number(log.app_earnings || 0) + Number(log.cash_collected || 0);
}

function getShiftNet(log) {
  return getShiftGross(log) - Number(log.petrol_cost || 0) - Number(log.other_expenses || 0);
}

function filterByTimeframe(logs, timeframe) {
  const now = new Date();
  const todayStr = now.toISOString().split('T')[0];

  return logs.filter(item => {
    if (!item.shift_date) return timeframe === 'all';
    if (timeframe === 'all') return true;
    if (timeframe === 'day') return item.shift_date === todayStr;

    const itemDate = new Date(item.shift_date + 'T00:00:00');
    if (timeframe === 'week') {
      const sevenDaysAgo = new Date();
      sevenDaysAgo.setHours(0, 0, 0, 0);
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
      return itemDate >= sevenDaysAgo;
    }
    if (timeframe === 'month') {
      return (
        itemDate.getMonth() === now.getMonth() &&
        itemDate.getFullYear() === now.getFullYear()
      );
    }
    return true;
  });
}

// ==========================================
// 3. SHARED FLEET SETTINGS (DRIVERS & CARS)
// ==========================================
async function syncSettingsFromCloud() {
  const client = getClient();
  if (!client) return;

  const { data, error } = await client.from('fleet_settings').select('*');
  if (!error && Array.isArray(data)) {
    data.forEach(row => {
      if (row.key === 'drivers' && Array.isArray(row.value)) {
        localStorage.setItem(DRIVERS_KEY, JSON.stringify(row.value));
      }
      if (row.key === 'cars' && Array.isArray(row.value)) {
        localStorage.setItem(CARS_KEY, JSON.stringify(row.value));
      }
    });
  }
}

async function pushSettingToCloud(key, valueArray) {
  const client = getClient();
  if (!client) return;
  const { error } = await client
    .from('fleet_settings')
    .upsert({ key, value: valueArray }, { onConflict: 'key' });
  if (error) {
    console.error('Failed to sync setting (' + key + '):', error.message);
  }
}

// --- DRIVERS ---
function getDrivers() {
  try {
    return JSON.parse(localStorage.getItem(DRIVERS_KEY) || '[]');
  } catch {
    return [];
  }
}

async function addDriver(name) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return false;

  const drivers = getDrivers();
  if (!drivers.includes(cleanName)) {
    drivers.push(cleanName);
    localStorage.setItem(DRIVERS_KEY, JSON.stringify(drivers));
    await pushSettingToCloud('drivers', drivers);
  }
  return true;
}

async function removeDriver(name) {
  const drivers = getDrivers().filter(d => d !== name);
  localStorage.setItem(DRIVERS_KEY, JSON.stringify(drivers));
  await pushSettingToCloud('drivers', drivers);
}

// --- VEHICLES ---
function getDefaultBurnRateForModel(modelName) {
  const m = String(modelName || '').toLowerCase();
  if (
    m.includes('magnite') ||
    m.includes('kwid') ||
    m.includes('swift') ||
    m.includes('celerio') ||
    m.includes('picanto') ||
    m.includes('i10') ||
    m.includes('vitz')
  ) {
    return 0.25; // ~25% of gross fares for economical compact cars
  }
  if (
    m.includes('polo') ||
    m.includes('corolla') ||
    m.includes('quest') ||
    m.includes('accent') ||
    m.includes('rio') ||
    m.includes('baleno')
  ) {
    return 0.29;
  }
  if (
    m.includes('suv') ||
    m.includes('fortuner') ||
    m.includes('x-trail') ||
    m.includes('tiguan') ||
    m.includes('2.0')
  ) {
    return 0.36;
  }
  return 0.28;
}

function getCars() {
  try {
    return JSON.parse(localStorage.getItem(CARS_KEY) || '[]');
  } catch {
    return [];
  }
}

async function addCar(model, reg, fullTankZar = 900) {
  const cleanModel = String(model || '').trim();
  const cleanReg = String(reg || '').trim().toUpperCase();
  const tank = Number(fullTankZar || 900);

  if (!cleanModel || !cleanReg || tank <= 0) return false;

  const cars = getCars();
  const existingIdx = cars.findIndex(c => c.reg === cleanReg);
  const carObj = {
    model: cleanModel,
    reg: cleanReg,
    fullTankZar: tank,
    baseBurnRate: getDefaultBurnRateForModel(cleanModel)
  };

  if (existingIdx >= 0) {
    cars[existingIdx] = carObj;
  } else {
    cars.push(carObj);
  }

  localStorage.setItem(CARS_KEY, JSON.stringify(cars));
  await pushSettingToCloud('cars', cars);
  return true;
}

async function removeCar(reg) {
  const cars = getCars().filter(c => c.reg !== reg);
  localStorage.setItem(CARS_KEY, JSON.stringify(cars));
  await pushSettingToCloud('cars', cars);
}

// ==========================================
// 4. SHIFT LOGS (CLOUD + LOCAL FALLBACK)
// ==========================================
async function getLogs() {
  const client = getClient();
  if (client) {
    const { data, error } = await client
      .from('fleet_logs')
      .select('*')
      .order('shift_date', { ascending: false })
      .order('id', { ascending: false });

    if (!error && Array.isArray(data)) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      return data;
    }
  }

  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
}

async function saveLog(entry) {
  const normalized = {
    shift_date: entry.shift_date,
    driver_name: entry.driver_name || 'Driver',
    car_model: entry.car_model || '',
    car_reg: String(entry.car_reg || '').toUpperCase(),
    app_earnings: Number(entry.app_earnings || 0),
    cash_collected: Number(entry.cash_collected || 0),
    petrol_cost: Number(entry.petrol_cost || 0),
    other_expenses: Number(entry.other_expenses || 0),
    notes: entry.notes || ''
  };

  const client = getClient();
  if (client) {
    const { error } = await client.from('fleet_logs').insert([normalized]);
    if (error) {
      alert('Error saving shift to cloud: ' + error.message);
      return false;
    }
    return true;
  }

  const existing = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
  normalized.id = Date.now();
  existing.unshift(normalized);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(existing));
  return true;
}

async function clearAllCloudLogs() {
  const client = getClient();
  if (client) {
    const { error } = await client.from('fleet_logs').delete().gte('id', 0);
    if (error) {
      alert('Error clearing cloud logs: ' + error.message);
      return false;
    }
  }
  localStorage.removeItem(STORAGE_KEY);
  return true;
}

// ==========================================
// 5. PER-VEHICLE SMART FUEL GAUGE ESTIMATOR
// ==========================================
function estimateFuelForCar(allLogs, carReg) {
  const cleanReg = String(carReg || '').trim().toUpperCase();
  const cars = getCars();
  const car = cars.find(c => c.reg === cleanReg) || {
    model: 'Vehicle',
    reg: cleanReg || 'UNASSIGNED',
    fullTankZar: 900,
    baseBurnRate: 0.25
  };

  const carLogs = (allLogs || []).filter(
    l => String(l.car_reg || '').trim().toUpperCase() === car.reg
  );

  let totalGross = 0;
  let totalPetrol = 0;
  carLogs.forEach(l => {
    totalGross += getShiftGross(l);
    totalPetrol += Number(l.petrol_cost || 0);
  });

  // Use empirical spend/earnings ratio once enough shifts are logged on this car
  const burnRate =
    totalGross > 1500 && totalPetrol > 0
      ? Math.min(Math.max(totalPetrol / totalGross, 0.14), 0.55)
      : car.baseBurnRate;

  // Replay shifts from oldest to newest so fuel adds and burns happen in order
  const chronological = [...carLogs].reverse();
  let remainingZar = 0;

  chronological.forEach(l => {
    const shiftGross = getShiftGross(l);
    const addedPetrol = Number(l.petrol_cost || 0);

    remainingZar += addedPetrol;
    if (remainingZar > car.fullTankZar) {
      remainingZar = car.fullTankZar;
    }

    const estimatedBurn = shiftGross * burnRate;
    remainingZar = Math.max(0, remainingZar - estimatedBurn);
  });

  const percentage = Math.min(
    100,
    Math.max(0, Math.round((remainingZar / car.fullTankZar) * 100))
  );

  return {
    car,
    remainingZar,
    fullTankZar: car.fullTankZar,
    percentage,
    burnRatePercent: Math.round(burnRate * 100)
  };
}
