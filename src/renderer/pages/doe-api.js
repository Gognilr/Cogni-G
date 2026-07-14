// G2 DOE API adapter。
(function () { var r = window.GwFeatureModules = window.GwFeatureModules || {}; r.doeApi = { unwrap: function (res) { return r.unwrap(res, 'doe.edit'); }, listCampaigns: function () { return window.api.doe.listCampaigns(); }, getCampaign: function (id) { return window.api.doe.getCampaign(id); }, convergence: function (id) { return window.api.doe.convergence(id); } }; }());
