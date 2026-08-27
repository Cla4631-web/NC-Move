(function (root) {
  var ROOMS = [
    "Living Room",
    "Kitchen",
    "Primary Bedroom",
    "Secondary Bedroom",
    "Bathroom 1",
    "Bathroom 2",
    "Entry / Hallways",
    "Closet",
    "Patio / Outdoor / Storage",
    "Whole Unit",
    "Other"
  ];

  var STARTERS = ROOMS.filter(function (name) {
    return name !== "Whole Unit" && name !== "Other";
  });

  var ALIASES = {
    "den": "Living Room",
    "main room": "Living Room",
    "living room": "Living Room",
    "kitchen": "Kitchen",
    "primary bedroom": "Primary Bedroom",
    "master bedroom": "Primary Bedroom",
    "secondary bedroom": "Secondary Bedroom",
    "secondary bedroom / office": "Secondary Bedroom",
    "2nd bedroom": "Secondary Bedroom",
    "second bedroom": "Secondary Bedroom",
    "bathroom": "Bathroom 1",
    "bath": "Bathroom 1",
    "bathroom 1": "Bathroom 1",
    "bathroom 2": "Bathroom 2",
    "entry": "Entry / Hallways",
    "hallway": "Entry / Hallways",
    "hallways": "Entry / Hallways",
    "entry / hallways": "Entry / Hallways",
    "closet": "Closet",
    "inside": "Closet",
    "inside closet": "Closet",
    "outside closet": "Closet",
    "patio": "Patio / Outdoor / Storage",
    "outdoor": "Patio / Outdoor / Storage",
    "garden": "Patio / Outdoor / Storage",
    "patio / outdoor / storage": "Patio / Outdoor / Storage",
    "whole unit": "Whole Unit",
    "whole apartment": "Whole Unit",
    "other": "Other"
  };

  function normalize(name) {
    var raw = String(name || "").trim();
    if (!raw) return "";
    var key = raw.toLowerCase().replace(/[.]+$/g, "").replace(/\s+/g, " ").trim();
    var i;
    for (i = 0; i < ROOMS.length; i++) {
      if (ROOMS[i].toLowerCase() === key) return ROOMS[i];
    }
    if (ALIASES[key]) return ALIASES[key];
    if (key.indexOf("outside closet") === 0) return "Closet";
    if (key.indexOf("closet") !== -1) return "Closet";
    if (key.indexOf("patio") === 0 || key.indexOf("garden") !== -1 || key.indexOf("pots") === 0) {
      return "Patio / Outdoor / Storage";
    }
    if (key.indexOf("living") === 0 || key === "main room" || key === "den") return "Living Room";
    return "Other";
  }

  function fillSelect(el, selected, opts) {
    opts = opts || {};
    if (!el) return;
    var names = opts.startersOnly ? STARTERS : ROOMS;
    var html = "";
    if (opts.placeholder) {
      html += '<option value="">' + opts.placeholder + "</option>";
    }
    names.forEach(function (name) {
      html += '<option value="' + name + '"' + (name === selected ? " selected" : "") + ">" + name + "</option>";
    });
    el.innerHTML = html;
  }

  root.NCMoveLists = {
    rooms: ROOMS,
    starters: STARTERS,
    normalize: normalize,
    fillSelect: fillSelect
  };
})(window);
