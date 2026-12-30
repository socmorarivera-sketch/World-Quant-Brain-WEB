# Orquestador central de World Quant Brain

## Alcance

`wqb_orchestrator.py` coordina, sin reemplazarlos, los seis módulos existentes y el ciclo de aprendizaje. La ejecución del pipeline local no equivale a enviar, simular o certificar una Alpha en WorldQuant BRAIN. Esos eventos requieren evidencia externa y se registran explícitamente.

## Pipeline cuantitativo

| Orden | Módulo | Entrada | Salida |
|---|---|---|---|
| 1 | LSTAR | `regime_df`: una serie de precios de mercado por fecha | Probabilidad/estado de régimen walk-forward, incorporada al panel por fecha |
| 2 | Elastic Net | `feature_panel`: panel activo-fecha, factores y `target_return` | Factores seleccionados y reporte CV |
| 3 | LightGBM + LSTM + Zero Factor Risk | Panel y factores seleccionados | `orthogonal_alpha` out-of-sample |
| 4 | Fama-MacBeth | Panel con fecha, activo, Alpha ortogonal y retorno | t-stat, prima media y Alpha certificada |
| 5 | Ledoit-Wolf CAPM | Retornos wide: fechas × activos | Covarianza contraída e intensidad delta |
| 6 | REF + t-Student elíptica | Alpha certificada por activo y covarianza | Pesos de cartera |

### Contratos de datos

- `regime_df`: columnas `date` y `close` (o `price_col` indicado); una observación por fecha, cronología ascendente. Es una serie de mercado agregada/benchmark, no un panel con múltiples activos.
- `feature_panel`: columnas `date`, `asset`, factores numéricos y `target_return` (o `target_col`). Una fila por activo-fecha. Los factores deben estar calculados sin información futura.
- `returns_wide`: índice de fechas y columnas de activos; retornos numéricos alineados. Se recomienda pasar `market_returns` de un benchmark real. Si se omite, el Módulo 5 utiliza el proxy equiponderado documentado.
- Los activos de `feature_panel` deben existir en las columnas de `returns_wide`.
- La validación cruzada de Módulo 2 requiere suficientes fechas distintas; LSTAR y el ensamble también requieren historial de entrenamiento suficiente. La probabilidad LSTAR se incorpora al panel como factor adicional; las fechas de calibración sin predicción permanecen ausentes y no se rellenan. El orquestador no inventa observaciones para satisfacer los requisitos.

## Ejemplo de construcción

```python
from wqb_memory import AlphaExperimentMemory
from wqb_alpha_generator import AlphaGenerator, AlphaManager
from wqb_meta_learner import MetaLearner
from wqb_learning_loop import AlphaLearningLoop
from wqb_orchestrator import WorldQuantBrainOrchestrator

memory = AlphaExperimentMemory("data/wqb_memory.sqlite")
manager = AlphaManager(memory, "data/wqb_alphas.sqlite")
generator = AlphaGenerator(fields=["close", "volume"], lookbacks=[5, 10, 20, 60])
learner = MetaLearner(memory, manager)
learning_loop = AlphaLearningLoop(generator, manager, learner)

orchestrator = WorldQuantBrainOrchestrator(
    memory=memory, manager=manager, generator=generator,
    learner=learner, learning_loop=learning_loop,
    event_db="data/wqb_events.sqlite",
    module_options={
        "m1": {"initial_train_size": 60},
        "m2": {"cv": 5},
        "m3": {"initial_train_fraction": 0.6, "seq_len": 5},
        "m4": {"t_threshold": 2.0},
        "m6": {"num_simulations": 100, "degrees_of_freedom": 5},
    },
)

# pipeline = orchestrator.run_six_modules(
#     regime_df=market_price_history,
#     feature_panel=asset_factor_panel,
#     returns_wide=asset_returns_wide,
#     feature_cols=["factor_1", "factor_2", "factor_3"],
#     target_col="target_return",
#     market_returns=benchmark_returns,
# )
```

## Ciclo de aprendizaje

Después de importar evaluaciones reales en la memoria, ejecutar:

```python
proposals = orchestrator.run_learning_cycle(
    source="BRAIN",  # o MARKET; nunca se mezclan
    metrics={"sharpe": {"weight": 1.0, "direction": "max"}},
    context_filter={"region": "USA", "universe": "TOP3000", "delay": 1},
)
```

Las propuestas nuevas quedan en `GENERATED`. Este paso no las envía ni simula automáticamente.

## Estados y evidencia

Transiciones registradas en una bitácora SQLite independiente:

1. `GENERATED → EXPORTED`: requiere `export_id`.
2. `EXPORTED → SIMULATED`: requiere `simulation_id`.
3. `SIMULATED → CERTIFIED`: requiere método, t-stat y `abs(t_stat) > threshold` (por defecto 2.0).
4. `REJECTED` y `RETIRED`: requieren motivo y respetan las transiciones permitidas por `AlphaManager`.

Ejemplo:

```python
orchestrator.record_event(alpha_id, "EXPORTED", evidence={"export_id": "..."})
orchestrator.record_event(alpha_id, "SIMULATED", evidence={"simulation_id": "..."})
orchestrator.record_event(alpha_id, "CERTIFIED", evidence={
    "method": "Fama-MacBeth", "t_stat": 2.35, "threshold": 2.0
})
```

La certificación local de Módulo 4 se devuelve en los artefactos del pipeline. No cambia por sí sola el estado del gestor: la transición de estado requiere la evidencia del proceso de evaluación correspondiente.

## Límites actuales

- No incluye todavía un conector autenticado ni automatización de envío/recuperación de resultados de BRAIN.
- No asume que los CSV de ejemplo del proyecto sean datos actuales de producción.
- No ejecuta el pipeline completo sin que el usuario proporcione los tres conjuntos de datos con los contratos anteriores.
- El módulo 6 se detiene si Fama-MacBeth no certifica la señal; no optimiza una cartera con una Alpha no certificada.

## Conexión de simulación con WorldQuant BRAIN

El adaptador `wqb_brain_api.py` se conecta mediante `BrainSimulationAdapter`. El orquestador expone `simulate_alpha_with_brain()` y `simulate_pending_with_brain()`. El primer método procesa una Alpha concreta; el segundo limita explícitamente el tamaño del lote.

La transición `GENERATED → EXPORTED` se registra inmediatamente después de que BRAIN devuelve `Location`, junto con el ID y URL de seguimiento. Si se interrumpe el polling, una ejecución posterior reanuda esa URL sin volver a enviar la Alpha. Al terminar, el detalle de BRAIN se guarda como evaluación `BRAIN` y el estado pasa a `SIMULATED`. No se asigna `CERTIFIED` automáticamente.
