# Adaptador de WorldQuant BRAIN

## Alcance

`wqb_brain_api.py` conecta el gestor de Alphas con la API de simulación de BRAIN. Implementa autenticación, envío de expresiones `REGULAR`, seguimiento de trabajos, recuperación del detalle de Alpha y del recordset PnL. **No envía Alphas a producción ni ejecuta `/submit`.**

## Autenticación

No se guardan credenciales en el código ni en el notebook. En Windows PowerShell, define las variables en la sesión:

```powershell
$env:WQ_BRAIN_USERNAME = "tu_correo"
$env:WQ_BRAIN_PASSWORD = "tu_contraseña"
```

También se puede usar un archivo JSON local con formato `["usuario", "contraseña"]` o `{"username":"...","password":"..."}`. No lo incluyas en ZIP, Git ni carpetas compartidas. El adaptador no imprime las credenciales.

Si BRAIN responde con `WWW-Authenticate: persona`, el adaptador detiene el proceso y comunica que se requiere completar la verificación interactiva. No intenta saltarse ese control.

## Flujo implementado

1. `POST /authentication` mediante HTTP Basic Auth.
2. `POST /simulations` con tipo `REGULAR`, configuración y expresión.
3. Persiste inmediatamente el identificador y `Location` de la simulación como evidencia del estado `EXPORTED`.
4. Consulta la URL de seguimiento y respeta `Retry-After`.
5. Recupera el identificador Alpha y consulta `GET /alphas/{alpha_id}`.
6. Normaliza métricas reconocidas de `is`, `os`, `train`, `test` y resumen.
7. Registra la evaluación con `source="BRAIN"` en la memoria de la misma Alpha.
8. Avanza a `SIMULATED` únicamente después de guardar la evaluación.

Si el proceso se interrumpe después del envío, la Alpha permanece `EXPORTED`. Al reanudar, se recupera la URL de la bitácora y se continúa el polling sin volver a enviar la expresión. Se rechazan URLs de seguimiento fuera de `https://api.worldquantbrain.com`.

## Configuración de simulación

`region` y `universe` son obligatorios y no se inventan. Se admiten los campos configurables `instrument_type`, `region`, `universe`, `delay`, `decay`, `neutralization`, `truncation`, `pasteurization`, `unit_handling`, `nan_handling`, `max_trade`, `test_period`, `language` y `visualization`. Los campos internos de genealogía del gestor no se envían a BRAIN.

## Uso desde el orquestador

```python
from wqb_memory import AlphaExperimentMemory
from wqb_alpha_generator import AlphaManager
from wqb_brain_api import BrainAPIClient, BrainSimulationAdapter
from wqb_orchestrator import WorldQuantBrainOrchestrator

memory = AlphaExperimentMemory("world_quant_brain_memory.sqlite")
manager = AlphaManager(memory, "world_quant_brain_alphas.sqlite")
# Crear también generator, learner y learning_loop según la configuración del proyecto.
client = BrainAPIClient.from_environment()
# orchestrator = WorldQuantBrainOrchestrator(memory=memory, manager=manager, ...)
# adapter = BrainSimulationAdapter(client, memory, manager, orchestrator)
# result = orchestrator.simulate_alpha_with_brain(
#     adapter, alpha_id, settings={"region": "USA", "universe": "TOP3000"}
# )
```

Para procesar un lote pequeño y secuencial: `adapter.simulate_pending(max_alphas=5, settings={...})`. El valor máximo es explícito para evitar envíos masivos accidentales.

## Límites y estados

- `SIMULATED` significa que BRAIN terminó la simulación y se recuperó al menos una métrica numérica reconocida; no significa que la Alpha esté certificada.
- `CERTIFIED` continúa siendo una decisión separada del proceso de certificación configurado. No se asigna automáticamente por Sharpe/Fitness.
- El adaptador no modifica el ciclo `CERTIFIED`, `REJECTED` o `RETIRED`.
- No se ejecutó una conexión real en esta entrega porque no se proporcionaron credenciales. Las pruebas usan respuestas HTTP simuladas; la autenticación real debe probarse desde el equipo/cuenta del usuario.
- La disponibilidad de campos, regiones, universos y permisos depende de la cuenta y de la plataforma.

## Referencias de API consultadas

- Documentación BRAIN API: autenticación, simulación, polling por `Location`/`Retry-After`, detalle Alpha y recordsets.
- https://platform.worldquantbrain.com/learn/documentation/brain-api/brain-api
