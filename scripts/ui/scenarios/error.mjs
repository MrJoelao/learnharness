export default {
	name: "error",
	description: "Empty data plus the scripted test provider: the first turn fails (rate_limit), the next turn answers \"Recovered after the scripted error.\"",
	testProvider: { script: "../test-provider-scripts/error-then-recover.json" },
};
