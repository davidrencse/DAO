import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    database_url: str = 'sqlite:///./data/dao.db'
    api_key: str = ''
    admin_key: str = ''
    sync_enabled: bool = False
    maps_key: str = ''
    maps_daily_units: int = 100
    maps_daily_budget: float = 1.0
    maps_unit_cost: float = .05
    adaption_key: str = ''
    deepseek_key: str = ''
    deepseek_model: str = 'deepseek-flash'
    external_training_enabled: bool = False
    libcal_token: str = ''
    libcal_api_base: str = 'https://nyu.libcal.com/api/1.1'
    artifact_dir: str = './data/models'
    todoist_token: str = ''
    todoist_project: str = ''
    todoist_student: str = ''

    @classmethod
    def from_env(cls):
        return cls(
            database_url=os.getenv('DAO_DATABASE_URL', cls.database_url),
            api_key=os.getenv('DAO_API_KEY', ''), admin_key=os.getenv('DAO_ADMIN_KEY', ''),
            sync_enabled=os.getenv('DAO_SYNC_ENABLED', '').lower() == 'true',
            maps_key=os.getenv('DAO_GOOGLE_MAPS_KEY', ''),
            maps_daily_units=int(os.getenv('DAO_MAPS_DAILY_UNITS', '100')),
            maps_daily_budget=float(os.getenv('DAO_MAPS_DAILY_BUDGET_USD', '1')),
            maps_unit_cost=float(os.getenv('DAO_MAPS_UNIT_COST_USD', '.05')),
            adaption_key=os.getenv('ADAPTION_API_KEY', ''),
            deepseek_key=os.getenv('DEEPSEEK_API_KEY', ''),
            deepseek_model=os.getenv('DAO_DEEPSEEK_MODEL', cls.deepseek_model),
            external_training_enabled=os.getenv('DAO_EXTERNAL_TRAINING_ENABLED', '').lower() == 'true',
            libcal_token=os.getenv('DAO_LIBCAL_TOKEN', ''),
            libcal_api_base=os.getenv('DAO_LIBCAL_API_BASE', cls.libcal_api_base),
            artifact_dir=os.getenv('DAO_ARTIFACT_DIR', './data/models'),
            todoist_token=os.getenv('DAO_TODOIST_TOKEN', ''),
            todoist_project=os.getenv('DAO_TODOIST_PROJECT', ''),
            todoist_student=os.getenv('DAO_TODOIST_STUDENT', ''),
        )

    def prepare(self):
        if self.database_url.startswith('sqlite:///'):
            Path(self.database_url.removeprefix('sqlite:///')).parent.mkdir(parents=True, exist_ok=True)
        Path(self.artifact_dir).mkdir(parents=True, exist_ok=True)
