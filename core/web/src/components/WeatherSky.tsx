import React, { useId } from 'react';
import type { Sky } from '../utils/weather.js';

// Match the studio's 720 × 280 stage. This layer also works with the non-WebGL poster.
export function WeatherSky({ sky }: { sky: Sky }) {
  const id = useId();
  const wet = sky === 'rain' || sky === 'storm';
  const snow = sky === 'snow';
  return <svg className="weather-sky" viewBox="0 0 720 280" aria-hidden="true">
    <defs>
      <radialGradient id={id + 'sun'} cx=".32" cy=".24" r=".78">
        <stop stopColor="#ffe771"/><stop offset=".65" stopColor="#ffb428"/><stop offset="1" stopColor="#fa8d15"/>
      </radialGradient>
      <linearGradient id={id + 'cloud'} x2=".2" y2="1">
        <stop stopColor="#f1f7ff"/><stop offset=".65" stopColor="#cddff5"/><stop offset="1" stopColor="#a2bfde"/>
      </linearGradient>
    </defs>
    {sky === 'sun' && <g transform="translate(108 54)">
      <g className="sky-rays" stroke="#ffb027" strokeWidth="5" strokeLinecap="round">
        {Array.from({length: 8}, (_, i) => <path key={i} transform={`rotate(${i*45})`} d="M0 -30v-7"/>)}
      </g>
      <circle r="22" fill={`url(#${id}sun)`}/>
    </g>}
    {sky === 'night' && <g className="sky-drift">
      <path d="M118 27a27 27 0 1 0 24 40Q97 73 118 27" fill={`url(#${id}sun)`}/>
      <path d="M148 22q0 10 10 10-10 0-10 10 0-10-10-10 10 0 10-10M569 42l4 8 9 2-9 3-4 9-3-9-9-3 9-2z" fill="#af96ff"/>
    </g>}
    {sky === 'cloud' && [[83, 31, 1], [548, 16, .78]].map(([x, y, scale], i) =>
      <g key={i} transform={`translate(${x} ${y}) scale(${scale})`}>
        <path className="sky-drift" style={{ animationDelay: i ? '-4s' : '0s' }}
          fill={`url(#${id}cloud)`} d="M20 47a17 17 0 1 1 3-34 24 24 0 0 1 45 3 16 16 0 1 1 3 31Z"/>
      </g>)}
    {sky === 'storm' && <path className="sky-bolt" d="M67 28h24L71 55h17L47 98l13-33H46Z" fill="#ffb52d"/>}
    {(wet || snow) && Array.from({length: snow ? 42 : 34}, (_, i) => {
      const duration = (snow ? 4.2 : .86) * (1 + (i % 5) * .11);
      return <g key={i} transform={`translate(${26 + (i * 181) % 670} 0)`}>
        <g className={snow ? 'sky-flake' : 'sky-drop'} transform={`translate(0 ${12 + (i * 79) % 220})`} style={{
          animationDuration: duration + 's', animationDelay: -duration * ((i * 37) % 101) / 101 + 's'
        }}>
          {snow ? i % 4 ? <circle r={2 + i % 3} fill="#a2cdef"/> :
            <path d="M-6 0H6M-3-5 3 5M-3 5 3-5" stroke="#80b8eb" strokeWidth="2.5" strokeLinecap="round"/>
            : <path d="M0 0l-4 12" stroke="#6eaee5" strokeWidth="3" strokeLinecap="round"/>}
        </g>
      </g>;
    })}
    {(sky === 'fog' || sky === 'wind') && [47, 85, 147, 198].map((y, i) =>
      <path key={i} className="sky-drift" style={{ animationDelay: -1.7*i+'s', animationDuration: sky === 'wind' ? '2s' : '10s' }}
        d={`M${[66, 503, 24, 580][i]} ${y}h95` + (sky === 'wind' ? 'a10 10 0 1 0-10-10' : 'm32 0h80')}
        fill="none" stroke={sky === 'wind' ? '#8cc1ca' : '#c3cdd8'} strokeLinecap="round" strokeWidth={sky === 'wind' ? 4 : 13}/>)}
  </svg>;
}
