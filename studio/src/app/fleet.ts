import { createContext, useContext } from "react";

/** Switches the Studio between fleet machines (each machine is one workspace). */
export const FleetSwitchContext = createContext<{ machineId: string; switchMachine: (id: string) => void }>({
  machineId: "",
  switchMachine: () => undefined,
});

export function useFleetSwitch() {
  return useContext(FleetSwitchContext);
}
